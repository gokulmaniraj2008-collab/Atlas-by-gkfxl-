import assert from 'node:assert/strict';
import test from 'node:test';
import { youtubeVideoId } from '../src/lib/youtubeUrl.ts';

test('extracts supported video links', () => {
  for (const url of [
    '5NV6Rdv1a3I',
    'https://www.youtube.com/watch?v=5NV6Rdv1a3I&list=abc',
    'https://youtu.be/5NV6Rdv1a3I?t=12',
    'https://m.youtube.com/shorts/5NV6Rdv1a3I',
    'https://www.youtube-nocookie.com/embed/5NV6Rdv1a3I',
    'https://music.youtube.com/watch?v=5NV6Rdv1a3I',
  ]) assert.equal(youtubeVideoId(url), '5NV6Rdv1a3I');
});

test('rejects unrelated hosts and invalid IDs', () => {
  for (const url of ['https://youtube.com.evil.test/watch?v=5NV6Rdv1a3I', 'https://youtube.com@evil.test/watch?v=5NV6Rdv1a3I', 'https://youtube.com/watch?v=bad', 'javascript:alert(1)', 'https://youtube.com/playlist?list=abc']) {
    assert.equal(youtubeVideoId(url), null);
  }
});
