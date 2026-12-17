// brain.js 를 화면과 다른 스레드에서 돌린다. 물음 { id, op, args } 에 { id, value } 나 { id, error } 로 답한다 (ask.js).
import { createBrain } from './brain.js';

const brain = createBrain();

self.onmessage = async ({ data: { id, op, args } }) => {
  try {
    self.postMessage({ id, value: await brain[op](args) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
