// 화면 동작. 규칙과 수 선택은 engine.js 에 있고, 사전이 필요한 계산은 워커(brain.js)에 물어본다(ask).
import { createAsk } from './ask.js';
import { dataUrl } from './brain.js';
import { isEarly, lastCharOf, shardOf, startsOf } from './engine.js';
import { addResult, parseRecord, recordText } from './record.js';
import { RULES, modelFile, modelKey } from './rules.js';
import { cleanName, createReporter } from './stats.js';
import { VERSION } from './version.js';

const $ = (id) => document.getElementById(id);
const TYPE_LABEL = ['', '방언', '북한어', '옛말'];
// 구분 코드 → 표시할 이름들. 구는 구분 코드에 4가 더해져 있다.
const kinds = (code) => [TYPE_LABEL[code & 3], code >= 4 ? '구' : ''].filter(Boolean);
const SETTINGS_KEY = 'kkeutmal.settings.v1';
const CHOICES = { level: ['easy', 'normal', 'hard'], first: ['me', 'bot'], tab: ['play', 'hint'], rule: Object.keys(RULES) };

// 저장소가 막혀 있어도(사생활 보호 모드 등) 게임은 그대로 되어야 한다.
const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* 누적만 건너뛴다 */ } },
};

function loadSettings() {
  const settings = { level: 'normal', first: 'me', tab: 'play', rule: Object.keys(RULES)[0] };
  try {
    const saved = JSON.parse(storage.get(SETTINGS_KEY)) ?? {};
    for (const [key, allowed] of Object.entries(CHOICES)) if (allowed.includes(saved[key])) settings[key] = saved[key];
  } catch { /* 깨진 값은 기본값으로 */ }
  settings.first = 'me'; // 처음 들어올 때는 늘 플레이어가 먼저 한다
  return settings;
}

const settings = loadSettings();
const saveSettings = () => storage.set(SETTINGS_KEY, JSON.stringify(settings));

// ── 플레이어와 판 결과 모으기 ──
// 이름은 처음 열 때 정하거나 미룰 수 있고, 언제든 바꿀 수 있다. 같은 이름이 여럿일 수 있어 기기마다 무작위 번호를 둔다.
const PLAYER_KEY = 'kkeutmal.player.v1';
const reporter = createReporter({ storage, endpointList: 'https://ansoeuanq.github.io/kkeutmal/stats-endpoint.txt' });
let player = null;
try { player = JSON.parse(storage.get(PLAYER_KEY)); } catch { /* 처음 온 사람 */ }

const WORKER_URL = new URL('./worker.js', import.meta.url).href;
const ask = createAsk(() => new Worker(WORKER_URL, { type: 'module' }), async () => (await import('./brain.js')).createBrain());

const RECORD_KEY = 'kkeutmal.record.v1';
let record = parseRecord(storage.get(RECORD_KEY));

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// '역'으로 / '가'로
const ro = (ch) => { const jong = (ch.charCodeAt(0) - 0xac00) % 28; return jong === 0 || jong === 8 ? '로' : '으로'; };
const startText = (last) => {
  const starts = startsOf(last);
  return starts.map((c) => `'${c}'`).join(' 또는 ') + ro(starts.at(-1));
};

function wordCells(word, linkFirst) {
  const box = el('span', { className: 'word' });
  box.setAttribute('aria-hidden', 'true');
  [...word].forEach((ch, i) => {
    const linked = (i === 0 && linkFirst) || i === word.length - 1;
    box.append(el('span', { className: linked ? 'cell link' : 'cell', textContent: ch }));
  });
  return box;
}

const count = (n) => n.toLocaleString('ko-KR');

// 지금 룰의 사전과 모델을 준비시키고, 준비되면 무엇을 아는 봇인지 보여 준다. 준비하는 동안에도 화면은 움직인다.
async function loadRule() {
  const { rule } = settings;
  $('status').classList.remove('error');
  $('status').textContent = '사전을 읽는 중이에요…';
  $('learned').textContent = '';
  try {
    const { words, kinds: known, games } = await ask('load', { rule });
    if (rule !== settings.rule) return; // 그사이 룰을 바꿨다
    const extra = known.map((kind) => TYPE_LABEL[kind]).join(', ');
    $('status').textContent = `${RULES[rule].name}의 말 ${count(words)}개를 아는 봇이에요.${extra ? ` ${extra}도 알아요.` : ''}`;
    $('learned').textContent = `봇이 배운 판: ${RULES[rule].name} ${count(games)}판`;
  } catch (error) {
    if (rule !== settings.rule) return;
    $('status').textContent = `사전을 읽지 못했어요 (${error.message}). 인터넷 연결을 확인하고 새로 고쳐 주세요.`;
    $('status').classList.add('error');
    throw error;
  }
}

const showRecord = () => { $('record').textContent = recordText(record); };

// ── 대결 ──

let game = null;

function newGame(event) {
  event?.preventDefault();
  checkVersion();
  const form = new FormData($('setup'));
  Object.assign(settings, { level: form.get('level'), first: form.get('first') });
  saveSettings();
  game = {
    rule: settings.rule,
    level: settings.level,
    first: settings.first,
    used: new Set(),
    last: null,
    over: false,
  };
  lockHintTab();
  $('chain').replaceChildren();
  $('result').hidden = true;
  $('move').hidden = false;
  $('move-input').value = '';
  $('move-error').textContent = '';
  if (settings.first === 'bot') botTurn();
  else myTurn();
}

// 지금 판의 상태를 붙여 워커에 묻는다
const askGame = (op, more = {}) => ask(op, { rule: game.rule, last: game.last, used: [...game.used], ...more });

// move: 워커가 준 { word, type(구분 코드), part(품사) }
function place({ word, type, part }, who) {
  const linkFirst = game.last !== null;
  game.used.add(word);
  game.lastMove = Date.now();
  if (game.used.size === 1) sendPlaying(); // 판이 시작됐다
  game.last = lastCharOf(word);
  lockHintTab();
  const name = who === 'me' ? '나' : '봇';
  const label = el('span', { className: 'who', textContent: name });
  for (const kind of kinds(type)) label.append(el('span', { className: 'tag', textContent: kind }));
  if (part) label.append(el('span', { className: 'tag part', textContent: part }));
  // 단어마다 '뜻' 버튼: 누르면 그 단어의 뜻풀이를 아래에 펼친다
  const def = el('p', { className: 'def', hidden: true });
  const toggle = el('button', { type: 'button', className: 'def-toggle', textContent: '뜻' });
  toggle.setAttribute('aria-label', `${word}의 뜻 보기`);
  toggle.addEventListener('click', () => {
    def.hidden = !def.hidden;
    if (!def.hidden && !def.dataset.word) fillDef(def, word);
  });
  label.append(toggle);
  const turn = el('li', { className: `turn ${who}` },
    el('span', { className: 'sr', textContent: `${name}: ${word}` }), label, wordCells(word, linkFirst), def);
  $('chain').append(turn);
  turn.scrollIntoView({ block: 'nearest' });
}

function setBusy(busy) {
  for (const control of $('move').querySelectorAll('input, button')) control.disabled = busy;
}

// 사전을 읽지 못했거나 계산이 실패했다. 판은 그대로 두고, 다시 해 볼 수 있게 한다.
function failed(error) {
  $('start-hint').textContent = '봇에게 물어보지 못했어요. 새 판을 시작하거나 새로 고쳐 주세요.';
  $('move-error').textContent = error.message;
}

function myTurn() {
  $('start-hint').textContent = (game.last === null
    ? '아무 단어로나 시작하세요.'
    : `${startText(game.last)} 시작하는 단어를 내세요.`)
    + (isEarly(game.used) ? ' 처음 3번은 한방단어를 쓸 수 없어요.' : '');
  setBusy(false);
  $('move-input').focus();
}

async function botTurn() {
  const current = game;
  setBusy(true);
  $('start-hint').textContent = '봇이 생각하고 있어요…';
  try {
    const [move] = await Promise.all([askGame('reply', { level: game.level }), new Promise((resolve) => setTimeout(resolve, 300))]);
    if (current !== game || game.over) return; // 그사이 새 판을 시작했다
    if (!move) {
      finish('me', `봇이 ${startText(game.last)} 시작하는 단어를 찾지 못했어요.`, 'bot-stuck');
      return;
    }
    place(move, 'bot');
    if (move.stuck) finish('bot', `${startText(game.last)} 시작하는 단어가 사전에 남아 있지 않아요.`, 'me-stuck');
    else myTurn();
  } catch (error) {
    if (current === game) failed(error);
  }
}

const REASON = {
  NOT_IN_RULE: (word) => {
    if (settings.rule === 'kkt' && word.length !== 3) return '쿵쿵따는 3글자 말만 쓸 수 있어요.';
    return `${RULES[settings.rule].name}의 사전에 없는 말이에요 (${RULES[settings.rule].allowed}).`;
  },
  WRONG_START: () => `${startText(game.last)} 시작해야 해요.`,
  USED: () => '이미 나온 단어예요.',
  HANBANG: () => '한방단어는 쓸 수 없어요.',
  EARLY_HANBANG: () => '처음 3번은 한방단어를 쓸 수 없어요.',
};
REASON.NOT_IN_DICT = REASON.NOT_IN_RULE; // 공개판 사전에는 룰이 쓰지 않는 말이 아예 없어 둘을 가르지 못한다

async function submitMove(event) {
  event.preventDefault();
  const word = $('move-input').value.trim();
  if (!word) return;
  const current = game;
  if (current.checking) return; // 한 번 누른 말을 아직 확인하는 중이다
  current.checking = true;
  $('move-error').textContent = '';
  try {
    const move = await askGame('check', { word });
    if (current !== game || game.over) return;
    if (move.reason) {
      $('move-error').textContent = REASON[move.reason](word);
      $('move-input').select();
      return;
    }
    $('move-input').value = '';
    place(move, 'me');
    botTurn();
  } catch (error) {
    if (current === game) failed(error);
  } finally {
    current.checking = false;
  }
}

async function giveUp() {
  const current = game;
  setBusy(true);
  const examples = game.last === null ? [] : await askGame('examples').catch(() => []);
  if (current !== game || game.over) return;
  finish('bot', examples.length ? `낼 수 있었던 단어: ${examples.join(', ')}` : '포기했어요.', 'give-up');
}

// end: 'me-stuck'(내가 이을 말이 없음) | 'bot-stuck'(봇이 이을 말이 없음) | 'give-up'(포기)
function finish(winner, reason, end) {
  game.over = true;
  lockHintTab();
  report(winner, end);
  checkVersion(); // 판 도중이라 미뤄 둔 업데이트가 있으면 이제 보여 준다
  record = addResult(record, game.level, winner === 'me');
  storage.set(RECORD_KEY, JSON.stringify(record));
  showRecord();
  $('result').textContent = `${winner === 'me' ? '이겼어요.' : '졌어요.'} ${reason}`;
  $('result').classList.toggle('lost', winner === 'bot');
  $('result').hidden = false;
  $('move').hidden = true;
  $('again').focus();
}

// 끝난 판을 승률 서버로 보낼 목록에 넣고 보낸다. 서버가 꺼져 있으면 기기에 남았다가 다음에 간다.
function report(winner, end) {
  if (!player) return;
  reporter.enqueue({
    v: 2,
    ver: VERSION, // 서버는 지금 배포된 버전의 판만 받는다
    id: player.id,
    name: player.name,
    at: new Date().toISOString(),
    rule: game.rule,
    trained: null, // 자가 대국과 스파링을 합친 봇 하나라 학습 방식을 따로 적지 않는다
    level: game.level,
    first: game.first,
    winner,
    end,
    words: [...game.used], // 나온 순서대로
    client: /; wv\)/.test(navigator.userAgent) ? 'app' : 'web', // 안드로이드 앱(웹뷰)인지
  });
  reporter.flush();
}

function showPlayer() {
  $('player').textContent = player ? `플레이어: ${player.name}` : '';
  $('stats-off').checked = reporter.isOff();
}

const GUEST = '손님'; // 이름을 정하지 않은 사람

// 이름을 정하거나 바꾼다. 미루면 '손님'으로 둔다. 기기 번호는 그대로라 이름을 바꿔도 기록이 이어진다.
function setName(name) {
  player = { id: player?.id ?? crypto.randomUUID(), name };
  storage.set(PLAYER_KEY, JSON.stringify(player));
  showPlayer();
}

function askName() {
  $('name-input').value = player && player.name !== GUEST ? player.name : '';
  $('name-error').textContent = '';
  $('name-dialog').showModal();
}

function wireName() {
  const dialog = $('name-dialog');
  $('name-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = cleanName($('name-input').value);
    if (!name) {
      $('name-error').textContent = '1~12자의 한글·영문·숫자로 정해 주세요. 공백, _, - 도 쓸 수 있어요.';
      $('name-input').focus();
      return;
    }
    setName(name);
    dialog.close();
  });
  $('name-later').addEventListener('click', () => dialog.close());
  // 정하지 않고 닫았다(나중에 정하기, Esc)
  dialog.addEventListener('close', () => {
    if (!player) setName(GUEST);
    if (!$('move').hidden) $('move-input').focus();
  });
  $('rename').addEventListener('click', askName);
}

// ── 뜻풀이 ──
// 뜻풀이는 512조각으로 나뉘어 있다. 누른 단어의 조각만 읽고, 읽은 조각은 기억해 둔다.

const defShards = new Map(); // 조각 번호 → Promise<Map<단어, 뜻>>

function defOf(word) {
  const id = shardOf(word);
  if (!defShards.has(id)) {
    defShards.set(id, fetch(`data/defs/${String(id).padStart(3, '0')}.txt`)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      })
      .then((text) => new Map(text.split(/\r?\n/).filter(Boolean).map((line) => {
        const tab = line.indexOf('\t');
        return [line.slice(0, tab), line.slice(tab + 1)];
      }))));
  }
  return defShards.get(id).then((defs) => defs.get(word) ?? null, () => {
    defShards.delete(id); // 다음에 다시 읽어 본다
    return undefined;
  });
}

async function fillDef(node, word) {
  node.dataset.word = word;
  node.textContent = '뜻을 읽는 중이에요…';
  const def = await defOf(word);
  if (node.dataset.word !== word) return; // 그사이 다른 단어로 바뀌었다
  node.textContent = def === undefined ? '뜻풀이를 읽지 못했어요.' : def ?? '사전에 뜻풀이가 없는 말이에요.';
}

// ── 탭 ──

// 추천 탭이 있으면 hint.js 가 돌려준 { refresh, reset }. 공개 배포판의 첫 화면에는 탭 줄도 추천 탭도 없어 null 로 남는다.
let hints = null;

function showTab(name) {
  if (!hints) return; // 대결 화면 하나뿐이다
  if ($(`tab-${name}`).disabled) return;
  for (const tab of CHOICES.tab) {
    const on = tab === name;
    $(`tab-${tab}`).setAttribute('aria-selected', on);
    $(`tab-${tab}`).tabIndex = on ? 0 : -1;
    $(`panel-${tab}`).hidden = !on;
  }
  settings.tab = name;
  saveSettings();
}

// 봇과 대결하는 동안(첫 단어가 나온 뒤 판이 끝나기 전)에는 추천 탭에 들어갈 수 없다.
// 판이 진행 중인가: 첫 단어가 나왔고 아직 끝나지 않았다.
const inProgress = () => Boolean(game) && game.used.size > 0 && !game.over;

function lockHintTab() {
  if (!hints) return;
  const locked = inProgress();
  $('tab-hint').disabled = locked;
  $('tab-hint').title = locked ? '대결이 끝나면 볼 수 있어요' : '';
}

// ── 룰(칸) ──

// 룰을 바꾸면 사전과 모델이 통째로 바뀌므로 판과 추천 기록을 새로 시작한다.
function showRule(rule) {
  settings.rule = rule;
  saveSettings();
  for (const button of $('rulebar').querySelectorAll('button')) {
    const on = button.value === rule;
    button.setAttribute('aria-pressed', on);
  }
  $('rule-note').textContent = RULES[rule].note;
  $('allowed').textContent = RULES[rule].allowed; // 맨 위에 '명사, 형용사, 부사 사용 가능'처럼 보여 준다
}

function buildRuleBar() {
  $('rulebar').replaceChildren(...Object.entries(RULES).map(([rule, { name }]) => {
    const button = el('button', { type: 'button', value: rule, textContent: name });
    button.addEventListener('click', () => {
      showRule(rule);
      prepare();
      hints?.reset();
      newGame();
    });
    return button;
  }));
}

function wire() {
  if (hints) {
    for (const tab of CHOICES.tab) $(`tab-${tab}`).addEventListener('click', () => showTab(tab));
    document.querySelector('.tabs').addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const next = settings.tab === 'play' ? 'hint' : 'play';
      if ($(`tab-${next}`).disabled) return;
      showTab(next);
      $(`tab-${next}`).focus();
    });
  }
  $('setup').addEventListener('submit', newGame);
  $('move').addEventListener('submit', submitMove);
  $('give-up').addEventListener('click', giveUp);
  // 단어를 긁어 복사하지 못하게 한다 (입력 칸에 직접 친 글은 예외)
  document.querySelector('main').addEventListener('copy', (event) => {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
  });
}

// ── 업데이트 잠금 ──
// 배포할 때 공개 사이트의 version.json 을 먼저 잠그고(locked), 새 파일을 올리며 새 버전으로 푼다(tools/deploy.mjs).
// 잠겨 있거나 이 화면이 옛 버전이면 게임을 막는다. 읽지 못하면(오프라인, 개발 중) 막지 않는다.
// 판 도중이면 막지 않고 미뤘다가, 판이 끝나면(finish) 다시 확인해 막는다.
async function checkVersion() {
  if (VERSION === 'dev') return;
  let live;
  try {
    const response = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) return;
    live = await response.json();
  } catch { return; }
  if (inProgress() && (live.locked || live.version !== VERSION)) return;
  if (live.locked) showLock('업데이트 중이에요', '앱과 웹을 새 버전으로 바꾸고 있어요. 잠시 뒤에 다시 확인해 주세요.', '다시 확인', checkVersion);
  else if (live.version !== VERSION) showLock('새 버전이 나왔어요', '새로 고친 뒤에 계속할 수 있어요.', '새로 고침', () => location.reload());
  else if ($('lock-dialog').open) $('lock-dialog').close();
}

// 판 도중이라는 신호를 승률 서버로 보낸다(30초마다). 배포 도구는 이 신호가 끊길 때까지(판이 끝날 때까지) 기다렸다가 올린다.
// 화면이 가려져 있거나 10분 넘게 수를 두지 않은 판은 보내지 않는다(열어 둔 채 떠난 판이 배포를 막지 않게).
function sendPlaying() {
  if (!player || !inProgress() || document.hidden || Date.now() - game.lastMove > 10 * 60 * 1000) return;
  reporter.playing({ id: player.id, ver: VERSION });
}

function showLock(title, text, action, onClick) {
  $('lock-title').textContent = title;
  $('lock-text').textContent = text;
  $('lock-action').textContent = action;
  $('lock-action').onclick = onClick;
  if (!$('lock-dialog').open) $('lock-dialog').showModal();
}

// ── 앱으로 쓰기 ──

// 서비스 워커(sw.js)를 켜서 인터넷이 없어도 열리게 하고, 설치할 수 있는 브라우저에서는 설치 버튼을 보여 준다.
function setupApp() {
  navigator.serviceWorker?.register('sw.js').catch(() => {});
  let offer = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // 브라우저가 띄우는 안내 대신 우리 버튼으로 묻는다
    offer = event;
    $('install').hidden = false;
  });
  $('install').addEventListener('click', async () => {
    offer.prompt();
    await offer.userChoice;
    $('install').hidden = true; // 같은 제안은 한 번만 쓸 수 있다
  });
  window.addEventListener('appinstalled', () => { $('install').hidden = true; });
  // navigator.standalone 은 아이폰·아이패드에만 있고, 홈 화면에서 연 것이 아니면 false 다
  $('install-ios').hidden = navigator.standalone !== false;
}

// 룰을 준비하고, 인터넷이 없어도 열리도록 쓰는 파일을 서비스 워커에 알린다.
// 서비스 워커가 켜지기 전에 받은 파일(이 화면, 스크립트, 사전)은 저장되지 않았기 때문이다. 작은 모델은 모든 룰의 것을 알린다.
function prepare() {
  return loadRule().then(() => {
    navigator.serviceWorker?.ready.then(({ active }) => active.postMessage([
      location.href, WORKER_URL, dataUrl('words.txt'), ...Object.keys(RULES).map((rule) => dataUrl(modelFile(modelKey(rule)))),
      ...performance.getEntriesByType('resource').map((entry) => entry.name),
    ]));
  }).catch(() => {}); // 못 읽은 까닭은 loadRule 이 화면에 적었다
}

async function init() {
  setupApp();
  $('setup').elements.level.value = settings.level;
  $('setup').elements.first.value = settings.first;
  // 추천 화면 코드는 첫 화면에 추천 탭이 있을 때만 불러온다
  if ($('panel-hint')) hints = (await import('./hint.js')).setupHints({ $, el, settings, startText, fillDef, TYPE_LABEL });
  buildRuleBar();
  showRule(settings.rule);
  wire();
  wireName();
  showRecord();
  prepare();
  document.querySelector('main').inert = false;
  showTab(settings.tab);
  newGame();
  $('stats-off').addEventListener('change', (event) => reporter.setOff(event.target.checked));
  window.addEventListener('online', () => reporter.flush());
  showPlayer();
  if (!player) askName();
  reporter.flush(); // 전에 못 보낸 판
  $('lock-dialog').addEventListener('cancel', (event) => event.preventDefault()); // Esc 로 닫지 못하게
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });
  setInterval(checkVersion, 2 * 60 * 1000);
  setInterval(sendPlaying, 30 * 1000);
}

init();
