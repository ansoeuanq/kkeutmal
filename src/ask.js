// 워커에 묻고 답을 기다리는 함수 ask(op, args) 를 만든다.
// openWorker: 워커를 켠다. localBrain: 모듈 워커를 모르는 옛 브라우저에서 화면이 직접 계산할 때 쓸 brain 을 불러온다.
export function createAsk(openWorker, localBrain) {
  const waiting = new Map(); // 물음 번호 → { op, args, resolve, reject }
  let count = 0;
  let local = null;
  let worker = null;

  const askLocal = async (op, args) => (await (local ??= localBrain()))[op](args);

  function fallBack() {
    worker?.terminate();
    worker = null;
    for (const { op, args, resolve, reject } of waiting.values()) askLocal(op, args).then(resolve, reject);
    waiting.clear();
  }

  try {
    worker = openWorker();
    worker.onmessage = ({ data: { id, value, error } }) => {
      const question = waiting.get(id);
      waiting.delete(id);
      if (error === undefined) question?.resolve(value);
      else question?.reject(new Error(error));
    };
    worker.onerror = fallBack;
  } catch { worker = null; }

  return (op, args) => (worker
    ? new Promise((resolve, reject) => {
      const id = ++count;
      waiting.set(id, { op, args, resolve, reject });
      worker.postMessage({ id, op, args });
    })
    : askLocal(op, args));
}
