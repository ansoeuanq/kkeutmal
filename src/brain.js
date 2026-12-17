// 사전과 모델을 들고 낱말 검사와 봇의 수를 계산한다. 사전 색인이 무거워 워커(worker.js)에서 돌려 화면이 멈추지 않게 한다.
import { buildDict, candidates, chooseMove, createContext, isEarly, posOf, validate } from './engine.js';
import { parseModel } from './learn.js';
import { RULES, contextOptions, modelFile, modelKey } from './rules.js';

// data 폴더의 파일 읽기. 워커에서 부르든 화면에서 부르든 같은 곳을 가리킨다.
export const dataUrl = (name) => new URL(`../data/${name}`, import.meta.url).href;
async function fetchData(name) {
  const response = await fetch(dataUrl(name));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export function createBrain(fetchText = fetchData) {
  let dict = null; // Promise<사전>
  const plays = new Map(); // 룰 → Promise<{ ctx, model }>

  const readDict = () => (dict ??= fetchText('words.txt').then(buildDict).catch((error) => { dict = null; throw error; })); // 다음에 다시 읽게 비운다

  // 그 룰의 사전(ctx)과 모델. 처음 쓸 때 만든다.
  function play(rule) {
    if (!plays.has(rule)) {
      if (plays.size >= 2) plays.delete(plays.keys().next().value); // 걸러 낸 사전은 크므로 둘만 둔다
      const made = Promise.all([readDict(), fetchText(modelFile(modelKey(rule))).catch(() => null)]) // 모델이 없으면 빈 모델로 둔다
        .then(([full, model]) => ({ ctx: createContext(full, contextOptions(full, rule)), model: parseModel(model) }));
      made.catch(() => plays.delete(rule));
      plays.set(rule, made);
    }
    return plays.get(rule);
  }

  const describe = (ctx, word) => ({ word, type: ctx.dict.types.get(word), part: posOf(ctx.dict, word) });
  const early = (used) => ({ early: isEarly(used) });

  return {
    play, // 추천 탭(hint.js)이 화면에서 직접 쓴다

    async load({ rule }) {
      const { ctx, model } = await play(rule);
      let words = 0;
      const kinds = new Set(); // 들어 있는 말의 구분: 1 방언, 2 북한어, 3 옛말
      for (const pool of ctx.dict.byFirst.values()) {
        words += pool.length;
        for (const word of pool) kinds.add(ctx.dict.types.get(word) & 3);
      }
      return { words, kinds: [1, 2, 3].filter((kind) => kinds.has(kind)), games: model.games };
    },

    async check({ rule, word, last, used }) {
      const { ctx } = await play(rule);
      const seen = new Set(used);
      const reason = validate(ctx, word, last, seen, early(seen));
      return reason ? { reason } : describe(ctx, word);
    },

    // 봇의 말. 이을 말이 없으면 null. stuck: 그 말을 받은 사람이 이을 말이 사전에 하나도 없다.
    async reply({ rule, level, last, used }) {
      const { ctx, model } = await play(rule);
      const seen = new Set(used);
      const word = chooseMove(ctx, last, seen, model, level, { ...early(seen), mistake: RULES[rule].mistake });
      if (word === null) return null;
      seen.add(word);
      return { ...describe(ctx, word), stuck: !candidates(ctx, word.at(-1), seen, early(seen)).length };
    },

    async examples({ rule, last, used }) {
      const { ctx } = await play(rule);
      const seen = new Set(used);
      const type = (word) => ctx.dict.types.get(word);
      return candidates(ctx, last, seen, early(seen)).sort((a, b) => type(a) - type(b)).slice(0, 3);
    },
  };
}
