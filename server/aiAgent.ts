import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  AgentPhase,
  AgentRunState,
  AgentStepEvent,
  PageObservation,
} from '../shared/types.ts';
import { browserManager } from './browserManager.ts';
import { log } from './logger.ts';
import { executeMcpTool } from './mcpServer.ts';
import { detectSensitiveAction } from './security.ts';
import { store } from './store.ts';

let sharedAi: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  if (!process.env.GEMINI_API_KEY) return null;
  if (!sharedAi) {
    sharedAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAi;
}

interface PlannedDecision {
  status: 'continue' | 'done' | 'blocked';
  thought: string;
  action?:
    | 'browser_navigate'
    | 'browser_back'
    | 'browser_forward'
    | 'browser_reload'
    | 'browser_click'
    | 'browser_fill'
    | 'browser_type'
    | 'browser_select'
    | 'browser_hover'
    | 'browser_scroll'
    | 'browser_press_key'
    | 'browser_wait'
    | 'browser_extract'
    | 'media_play'
    | 'media_pause';
  selector?: string;
  value?: string;
  url?: string;
  key?: string;
  deltaY?: number;
  pressEnter?: boolean;
  requiresConfirmation?: boolean;
  confirmationReason?: string;
  summary?: string;
}

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['continue', 'done', 'blocked'] },
    thought: { type: 'string', description: 'Concise reasoning for this step.' },
    action: {
      type: 'string',
      enum: [
        'browser_navigate',
        'browser_back',
        'browser_forward',
        'browser_reload',
        'browser_click',
        'browser_fill',
        'browser_type',
        'browser_select',
        'browser_hover',
        'browser_scroll',
        'browser_press_key',
        'browser_wait',
        'browser_extract',
        'media_play',
        'media_pause',
      ],
    },
    selector: { type: 'string' },
    value: { type: 'string' },
    url: { type: 'string' },
    key: { type: 'string' },
    deltaY: { type: 'number' },
    pressEnter: { type: 'boolean' },
    requiresConfirmation: { type: 'boolean' },
    confirmationReason: { type: 'string' },
    summary: { type: 'string' },
  },
  required: ['status', 'thought'],
};

interface ActiveRunControl {
  state: AgentRunState;
  canceled: boolean;
  confirmationResolver: ((approved: boolean) => void) | null;
}

class AgentController {
  private runs = new Map<string, ActiveRunControl>();
  private latestBySession = new Map<string, string>();
  private emitFn: (event: string, payload: unknown) => void = () => {};

  setEmitter(fn: (event: string, payload: unknown) => void): void {
    this.emitFn = fn;
  }

  getLatestRun(sessionId: string): AgentRunState | null {
    const id = this.latestBySession.get(sessionId);
    return id ? this.runs.get(id)?.state ?? null : null;
  }

  cancelRun(runId: string): boolean {
    const ctrl = this.runs.get(runId);
    if (!ctrl) return false;
    ctrl.canceled = true;
    if (ctrl.confirmationResolver) {
      ctrl.confirmationResolver(false);
      ctrl.confirmationResolver = null;
    }
    ctrl.state.status = 'canceled';
    ctrl.state.pendingConfirmation = undefined;
    ctrl.state.finishedAt = Date.now();
    this.pushStep(ctrl, 0, 'CANCELED', 'Agent stopped', 'User canceled the autonomous browser run.');
    this.emitState(ctrl.state);
    return true;
  }

  resolveConfirmation(runId: string, confirmationId: string, approved: boolean): boolean {
    const ctrl = this.runs.get(runId);
    if (!ctrl || !ctrl.state.pendingConfirmation || ctrl.state.pendingConfirmation.id !== confirmationId) {
      return false;
    }
    if (ctrl.confirmationResolver) {
      const resolver = ctrl.confirmationResolver;
      ctrl.confirmationResolver = null;
      ctrl.state.pendingConfirmation = undefined;
      resolver(approved);
      return true;
    }
    return false;
  }

  private pushStep(
    ctrl: ActiveRunControl,
    step: number,
    phase: AgentPhase,
    title: string,
    detail: string,
    extra: Partial<AgentStepEvent> = {},
  ): void {
    const ev: AgentStepEvent = {
      id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      runId: ctrl.state.runId,
      step,
      phase,
      title,
      detail,
      timestamp: Date.now(),
      ...extra,
    };
    ctrl.state.steps.push(ev);
    this.emitFn('agent:step', { sessionId: ctrl.state.sessionId, runId: ctrl.state.runId, step: ev });
  }

  private emitState(state: AgentRunState): void {
    this.emitFn('agent:state', { sessionId: state.sessionId, state });
  }

  async startRun(sessionId: string, tabId: string | undefined, goal: string): Promise<AgentRunState> {
    const ai = getGeminiClient();
    if (!ai) {
      throw new Error('GEMINI_API_KEY is not configured on the server. Configure it in Settings > Secrets to run the AI Browser Agent.');
    }

    const session = await browserManager.ensureSession(sessionId);
    const activeTab = browserManager.getTab(session.id, tabId);
    if (!activeTab) throw new Error('No active browser tab available.');

    const runId = `agent_${crypto.randomBytes(5).toString('hex')}`;
    const state: AgentRunState = {
      runId,
      sessionId: session.id,
      tabId: activeTab.id,
      goal: goal.trim(),
      status: 'running',
      steps: [],
      startedAt: Date.now(),
    };

    const ctrl: ActiveRunControl = { state, canceled: false, confirmationResolver: null };
    this.runs.set(runId, ctrl);
    this.latestBySession.set(session.id, runId);
    this.emitState(state);

    // Run loop asynchronously so the REST call returns immediately while WebSocket streams live progress
    this.executeLoop(ai, ctrl).catch((err) => {
      log('error', 'agent.loop_crash', { runId, error: err instanceof Error ? err.message : String(err) });
      ctrl.state.status = 'failed';
      ctrl.state.summary = err instanceof Error ? err.message : String(err);
      ctrl.state.finishedAt = Date.now();
      this.pushStep(ctrl, ctrl.state.steps.length, 'ERROR', 'Agent error', ctrl.state.summary);
      this.emitState(ctrl.state);
    });

    return state;
  }

  private async executeLoop(ai: GoogleGenAI, ctrl: ActiveRunControl): Promise<void> {
    const prefs = store.getPreferences();
    const maxSteps = Math.max(1, Math.min(15, prefs.maxAgentSteps || 8));
    const deadline = Date.now() + Math.max(15, Math.min(180, prefs.maxAgentSeconds || 90)) * 1000;
    const historyNotes: string[] = [];

    for (let stepNum = 1; stepNum <= maxSteps; stepNum++) {
      if (ctrl.canceled) return;
      if (Date.now() > deadline) {
        ctrl.state.status = 'failed';
        ctrl.state.summary = 'Stopped safely after reaching the configured time limit.';
        ctrl.state.finishedAt = Date.now();
        this.pushStep(ctrl, stepNum, 'ERROR', 'Time limit reached', ctrl.state.summary);
        this.emitState(ctrl.state);
        return;
      }

      // 1. OBSERVE
      const obs = await browserManager.observePage(ctrl.state.sessionId, ctrl.state.tabId);
      this.pushStep(
        ctrl,
        stepNum,
        'OBSERVE',
        `Inspected ${obs.title || obs.url}`,
        `${obs.elements.length} interactive elements · URL: ${obs.url}${obs.video.hasVideo ? ' · Video player detected' : ''}`,
      );

      if (obs.hasCaptcha) {
        ctrl.state.status = 'failed';
        ctrl.state.summary =
          obs.captchaMessage || 'CAPTCHA detected. Atlas Browser never bypasses access restrictions.';
        ctrl.state.finishedAt = Date.now();
        this.pushStep(ctrl, stepNum, 'ERROR', 'Human verification required', ctrl.state.summary);
        this.emitState(ctrl.state);
        return;
      }

      // 2. PLAN
      const decision = await this.planNextAction(ai, ctrl.state.goal, obs, historyNotes);
      if (ctrl.canceled) return;

      this.pushStep(
        ctrl,
        stepNum,
        'PLAN',
        decision.status === 'done'
          ? 'Goal complete'
          : decision.status === 'blocked'
            ? 'Cannot proceed'
            : `Next action: ${decision.action || 'inspect'}`,
        decision.thought,
        { tool: decision.action },
      );

      if (decision.status === 'done') {
        ctrl.state.status = 'completed';
        ctrl.state.summary = decision.summary || decision.thought;
        ctrl.state.finishedAt = Date.now();
        this.pushStep(ctrl, stepNum, 'DONE', 'Completed goal', ctrl.state.summary);
        this.emitState(ctrl.state);
        return;
      }

      if (decision.status === 'blocked' || !decision.action) {
        ctrl.state.status = 'failed';
        ctrl.state.summary = decision.summary || decision.thought || 'Agent could not complete the instruction safely.';
        ctrl.state.finishedAt = Date.now();
        this.pushStep(ctrl, stepNum, 'ERROR', 'Blocked', ctrl.state.summary);
        this.emitState(ctrl.state);
        return;
      }

      // Safety confirmation check
      const targetElement = decision.selector
        ? obs.elements.find((e) => e.selector === decision.selector)
        : undefined;
      const targetLabel = `${targetElement?.text || ''} ${decision.selector || ''} ${decision.value || ''}`;
      const heuristic = detectSensitiveAction(
        decision.action.replace('browser_', ''),
        targetLabel,
        obs.url,
        obs.hasPasswordField || obs.hasPaymentIndicator,
      );

      const needsConfirm =
        prefs.requireConfirmationForSensitive &&
        (Boolean(decision.requiresConfirmation) || heuristic.sensitive);

      if (needsConfirm) {
        const confirmationId = `cfm_${crypto.randomBytes(4).toString('hex')}`;
        const reason =
          decision.confirmationReason ||
          heuristic.reason ||
          'This action may submit sensitive data or trigger an irreversible operation.';
        ctrl.state.status = 'awaiting_confirmation';
        ctrl.state.pendingConfirmation = {
          id: confirmationId,
          action: decision.action,
          args: {
            selector: decision.selector,
            value: decision.value,
            url: decision.url,
            key: decision.key,
          },
          reason,
        };
        this.pushStep(ctrl, stepNum, 'CONFIRM', 'Approval required', reason, {
          tool: decision.action,
          requiresConfirmation: true,
          confirmationId,
          confirmationReason: reason,
        });
        this.emitState(ctrl.state);

        const approved = await new Promise<boolean>((resolve) => {
          ctrl.confirmationResolver = resolve;
        });
        if (ctrl.canceled) return;
        if (!approved) {
          ctrl.state.status = 'canceled';
          ctrl.state.summary = 'Action declined by user. No sensitive action was executed.';
          ctrl.state.finishedAt = Date.now();
          this.pushStep(ctrl, stepNum, 'CANCELED', 'Declined by user', ctrl.state.summary);
          this.emitState(ctrl.state);
          return;
        }
        ctrl.state.status = 'running';
        this.emitState(ctrl.state);
      }

      // 3. ACT
      const actResult = await this.executeDecision(ctrl.state.sessionId, ctrl.state.tabId, decision);
      this.pushStep(
        ctrl,
        stepNum,
        'ACT',
        `${decision.action}${decision.selector ? ` (${decision.selector})` : ''}${decision.url ? ` → ${decision.url}` : ''}`,
        actResult.ok
          ? actResult.verificationNote || 'Action executed.'
          : actResult.error?.message || 'Action failed.',
        {
          tool: decision.action,
          resultOk: actResult.ok,
          args: {
            selector: decision.selector,
            value: decision.value,
            url: decision.url,
            key: decision.key,
          },
        },
      );

      // 4. VERIFY or 5. RECOVER
      if (actResult.ok) {
        const afterObs = await browserManager.observePage(ctrl.state.sessionId, ctrl.state.tabId);
        const verifyNote =
          decision.action === 'browser_navigate'
            ? `Verified current page URL: ${afterObs.url} ("${afterObs.title}")`
            : actResult.verified
              ? `Verified state change (${actResult.durationMs}ms)`
              : `Executed in ${actResult.durationMs}ms`;
        this.pushStep(ctrl, stepNum, 'VERIFY', 'Action verified', verifyNote, { resultOk: true });
        historyNotes.push(
          `Step ${stepNum}: ${decision.action} (${decision.selector || decision.url || decision.key || ''}) -> OK. Now on ${afterObs.url}`,
        );
      } else {
        const recoveryMsg = actResult.error?.recovery || 'Will re-observe DOM and choose a fallback selector.';
        this.pushStep(ctrl, stepNum, 'RECOVER', 'Recovering from error', recoveryMsg, { resultOk: false });
        historyNotes.push(
          `Step ${stepNum}: ${decision.action} FAILED (${actResult.error?.message}). Recovery hint: ${recoveryMsg}`,
        );
      }
    }

    ctrl.state.status = 'completed';
    ctrl.state.summary = `Reached bounded step limit (${maxSteps} steps). Inspect the trace for completed actions.`;
    ctrl.state.finishedAt = Date.now();
    this.pushStep(ctrl, maxSteps, 'DONE', 'Step limit reached', ctrl.state.summary);
    this.emitState(ctrl.state);
  }

  private async executeDecision(sessionId: string, tabId: string, d: PlannedDecision) {
    if (d.action === 'media_play') {
      return browserManager.controlMedia(sessionId, tabId, { type: 'play' });
    }
    if (d.action === 'media_pause') {
      return browserManager.controlMedia(sessionId, tabId, { type: 'pause' });
    }
    const args: Record<string, unknown> = { sessionId, tabId };
    if (d.url) args.url = d.url;
    if (d.selector) args.selector = d.selector;
    if (d.value !== undefined) {
      if (d.action === 'browser_type') args.text = d.value;
      else args.value = d.value;
    }
    if (d.key) args.key = d.key;
    if (typeof d.deltaY === 'number') args.deltaY = d.deltaY;
    if (typeof d.pressEnter === 'boolean') args.pressEnter = d.pressEnter;
    return executeMcpTool(d.action || 'browser_get_state', args);
  }

  private async planNextAction(
    ai: GoogleGenAI,
    goal: string,
    obs: PageObservation,
    historyNotes: string[],
  ): Promise<PlannedDecision> {
    const promptPayload = {
      goal,
      currentPage: {
        url: obs.url,
        title: obs.title,
        scrollY: obs.scrollY,
        scrollHeight: obs.scrollHeight,
        hasVideo: obs.video.hasVideo,
        videoPaused: obs.video.paused,
        videoTime: Number(obs.video.currentTime.toFixed(1)),
        videoDuration: Number(obs.video.duration.toFixed(1)),
        hasPasswordField: obs.hasPasswordField,
        hasPaymentIndicator: obs.hasPaymentIndicator,
      },
      visibleTextExcerpt: obs.textExcerpt.slice(0, 2600),
      interactiveElements: obs.elements.slice(0, 40).map((e) => ({
        i: e.index,
        tag: e.tag,
        role: e.role,
        text: e.text,
        selector: e.selector,
        sensitive: e.sensitive,
        options: e.options?.slice(0, 8),
      })),
      previousSteps: historyNotes.slice(-6),
    };

    const systemInstruction = [
      'You are the Atlas Browser autonomous agent operating inside a real Chromium browser.',
      'Follow OBSERVE -> PLAN -> ACT -> VERIFY -> RECOVER.',
      'Use only exact selectors listed in interactiveElements or valid standard URLs (including atlas://test-lab).',
      'Never ask for, invent, or expose passwords, cookies, or authentication tokens.',
      'Set requiresConfirmation=true for any purchase, payment, order, account deletion, or sensitive form submission.',
      'Never try to bypass CAPTCHAs or access restrictions.',
      'When the user goal is satisfied, return status="done" with a concise, clear summary.',
      'Respond with strictly valid JSON matching the requested schema.',
    ].join(' ');

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: JSON.stringify(promptPayload),
      system_instruction: systemInstruction,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: PLAN_SCHEMA,
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      throw new Error('Gemini returned an empty agent plan.');
    }
    return JSON.parse(raw) as PlannedDecision;
  }
}

export const aiAgent = new AgentController();
