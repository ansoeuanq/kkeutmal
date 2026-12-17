// 판 결과를 승률 서버로 보낸다. 서버는 이 PC의 WSL 에서 돌고 Cloudflare 빠른 터널로 열려 있어 주소가 가끔 바뀐다.
// 그래서 지금 주소는 공개 저장소의 stats-endpoint.txt 에서 읽는다(서버를 켤 때 서버가 고쳐 적는다).
// 못 보낸 결과는 기기에 쌓아 두었다가 다음에 보낸다.

export const OUTBOX_LIMIT = 200;
const OUTBOX_KEY = 'kkeutmal.outbox.v1';
const OFF_KEY = 'kkeutmal.stats.off.v1';

// 플레이어 이름: 앞뒤 공백을 떼고 1~12자의 한글 음절·영문·숫자·공백·_·- 만. 맞지 않으면 null.
export function cleanName(input) {
  if (typeof input !== 'string') return null;
  const name = input.trim();
  return /^[가-힣A-Za-z0-9 _-]{1,12}$/.test(name) ? name : null;
}

// storage: { get, set } (app.js 의 막혀도 안 죽는 저장소). endpointList: 서버 주소가 적힌 파일의 주소.
export function createReporter({ storage, fetch = globalThis.fetch, endpointList }) {
  const read = () => {
    try { return JSON.parse(storage.get(OUTBOX_KEY)) ?? []; } catch { return []; }
  };
  const write = (list) => storage.set(OUTBOX_KEY, JSON.stringify(list));
  const isOff = () => storage.get(OFF_KEY) === '1';
  let flushing = null;

  // 서버 주소. 한 번 읽으면 이 화면이 열려 있는 동안 기억하고, 그 주소가 죽으면(터널이 바뀜) 다시 읽는다.
  let base = null;
  async function endpoint() {
    const text = (await (await fetch(`${endpointList}?t=${Date.now()}`, { cache: 'no-store' })).text()).trim();
    return /^https:\/\/[\w.-]+$/.test(text) ? text : null; // 서버가 아직 주소를 적지 않았으면 null
  }

  async function post(path, body) {
    for (;;) {
      const remembered = base !== null;
      base ??= await endpoint();
      if (base === null) return null;
      let failure;
      try {
        const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true });
        // 502 와 520 이상은 우리 서버가 아니라 Cloudflare 가 "터널 너머에 닿지 않는다"고 답한 것이다
        if (response.status !== 502 && response.status < 520) return response;
        failure = response;
      } catch (error) { failure = error; }
      base = null;
      if (!remembered) { // 막 읽은 주소인데도 안 되면 서버가 꺼진 것이다
        if (failure instanceof Error) throw failure;
        return failure;
      }
    }
  }

  async function send() {
    for (let list = read(); list.length; list = read()) {
      const body = JSON.stringify(list[0]);
      const response = await post('/api/games', body);
      // 서버 문제(5xx)이거나 잠시 막힌 것(408·429)이면 남겨 두고 다음에 다시 보낸다
      if (!response || response.status >= 500 || response.status === 408 || response.status === 429) return;
      // 받았거나(2xx) 잘못된 결과라 거절당했다(4xx): 그 판만 지운다. 보내는 사이에 쌓인 판을 덮어쓰지 않게 목록을 새로 읽는다.
      const now = read();
      const at = now.findIndex((result) => JSON.stringify(result) === body);
      if (at >= 0) write(now.filter((_, i) => i !== at));
      if (at >= 0 && read().length >= now.length) return; // 저장이 막혀 지우지 못했다: 같은 판을 되풀이해 보내지 않는다
    }
  }

  return {
    enqueue(result) {
      if (isOff()) return;
      write([...read(), result].slice(-OUTBOX_LIMIT));
    },
    // 한 번에 하나만 돈다. 네트워크가 끊겨 있으면 조용히 다음으로 미룬다.
    flush() {
      if (isOff()) return Promise.resolve();
      flushing ??= send().catch(() => {}).finally(() => { flushing = null; });
      return flushing;
    },
    // 판 도중이라는 신호 { id, ver }. 배포 도구가 판이 끝나기를 기다리는 데 쓴다. 쌓아 두지 않고, 못 보내면 그만이다.
    async playing(info) {
      if (isOff()) return;
      try {
        await post('/api/playing', JSON.stringify(info));
      } catch { /* 다음 신호에 다시 */ }
    },
    pending: () => read().length,
    isOff,
    setOff(off) {
      storage.set(OFF_KEY, off ? '1' : '0');
      if (off) write([]);
    },
  };
}
