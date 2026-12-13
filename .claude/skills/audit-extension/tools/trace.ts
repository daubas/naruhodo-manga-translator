/**
 * 盤點時讀最新一次除錯錄製的 trace.jsonl：node .claude/skills/audit-extension/tools/trace.ts <指令> ...
 *   session                                  印出最新 session 名稱、資料夾與目前行數
 *   wait <event> [--since n] [--count k] [--timeout s]
 *                                            等到第 n 行之後出現 k 筆（預設 1）名稱含 event 的記錄，印出行號（預設 60 秒，逾時 exit 1）
 *   pairs [--since n]                        每組 translate:request／response 配成「原文 → 譯文」，附行號
 *   context [--since n]                      每個 translate:request 帶的 priorPages（每頁頭尾一句）與 Series Notes
 *   shrunk [--since n]                       overlay:show 裡「譯文比原文少排行、字又被縮小」的框（#129），最後一行是符合數／總框數
 *   check [--since n]                        走 check-site 清單用：逐行列翻頁、候選、crop、job、快取、譯文送出與蓋上（truncated、skipped）
 *                                            和值得注意的事件，最後印 C5（每秒最多幾次 capture）、D2（overlayHiddenMs）、
 *                                            用掉的 Translated Pages 與 G1 要看的錯誤事件
 *   shown [--since n]                        每個 overlay:show 實際蓋上的框外字（loose）與沒蓋的項目和原因（unreadable、sfx）；
 *                                            pairs 有譯文、這裡沒蓋上，才是「框外文字有譯文卻沒蓋」
 * 都可以加 --session <名稱> 指定別的 session。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEBUG_DIR } from '../../../../scripts/debug-chrome.ts';
import { latestSession } from '../../../../scripts/debug-session.ts';

interface Item {
  id: string;
  kind: string;
  orientation?: string;
  原文?: string;
  譯文?: string;
  unreadable?: boolean;
}

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const since = Number(option('--since') ?? 0);
const session = option('--session') ?? latestSession(readdirSync(DEBUG_DIR));
if (session === undefined) throw new Error(`${DEBUG_DIR} 裡還沒有錄製記錄；先在 Terminal 面板跑 npm run debug:chrome`);
const file = join(DEBUG_DIR, session, 'trace.jsonl');

/** 第 since 行之後的記錄，附 1 起算的行號。 */
function records(): { line: number; event: string; data: any; at: number }[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((text, i) => (i + 1 > since && text !== '' ? [{ line: i + 1, ...(JSON.parse(text) as { event: string; data: any; at: number }) }] : []));
}

/** request 與 response 照 item id 的集合配對：同時翻兩頁時 response 會交錯回來，先進先出會配錯。 */
function pairs(): string[] {
  const idsOf = (items: readonly Item[]) => items.map((it) => it.id).sort().join(',');
  const pending: { line: number; items: Item[] }[] = [];
  const out: string[] = [];
  for (const { line, event, data } of records()) {
    if (event === 'translate:request') pending.push({ line, items: data.input.items });
    if (event !== 'translate:response') continue;
    const translated: Item[] = data.output?.items ?? [];
    const at = pending.findIndex((request) => idsOf(request.items) === idsOf(translated));
    const request = at === -1 ? undefined : pending.splice(at, 1)[0];
    if (request === undefined) {
      out.push(`\n=== response L${line}：找不到 id 相同的 request（大概在 --since 之前）`);
      continue;
    }
    out.push(`\n=== request L${request.line} → response L${line}`);
    const byId = new Map(translated.map((it) => [it.id, it]));
    for (const it of request.items) {
      const t = byId.get(it.id);
      const tag = `${it.kind}${it.orientation === 'vertical' ? '|直' : ''}`;
      out.push(`${it.id} [${tag}] ${it.原文}  →  ${t?.unreadable ? '(unreadable)' : (t?.譯文 ?? '(無)')}`);
    }
  }
  return out;
}

/** 每個 translate:request 帶了哪些上下文：priorPages 每頁的頭尾一句、Series Notes。跨頁兩頁的 priorPages 一樣、暱稱和本名各記一條，都是從這裡看出來的。 */
function context(): string[] {
  const out: string[] = [];
  for (const { line, event, data } of records()) {
    if (event !== 'translate:request') continue;
    const { items, priorPages, seriesNotes } = data.input as {
      items: Item[];
      priorPages: { 原文: string }[][];
      seriesNotes: { 原文: string; 譯文: string }[];
    };
    out.push(`\n=== L${line} items ${items.length}，第一句 ${items[0]?.原文 ?? '(無)'}`);
    priorPages.forEach((page, i) => out.push(`  priorPages[${i}] ${page[0]?.原文 ?? ''} … ${page.at(-1)?.原文 ?? ''}`));
    if (seriesNotes.length > 0) out.push(`  notes ${seriesNotes.map((n) => `${n.原文}→${n.譯文}`).join('、')}`);
  }
  return out;
}

/**
 * 行數選擇害字被縮小（#129）：譯文實際排出的行數比原文少，而且字級縮到起始字級的 85% 以下。
 * 這類框多半停在第 1 階、沒截斷，畫面上只看得出字小；挑行數時顧及字級的修法會讓它歸零，所以也當回歸檢查。
 */
function shrunk(): string[] {
  const out: string[] = [];
  let total = 0;
  for (const { line, event, data } of records()) {
    if (event !== 'overlay:show') continue;
    for (const fit of data.fits as {
      id: string;
      譯文: string;
      originalLines: number;
      renderedLines: number;
      startPx: number;
      size: number;
      fillRate: number | null;
    }[]) {
      total++;
      if (!(fit.renderedLines < fit.originalLines && fit.size < 0.85 * fit.startPx)) continue;
      out.push(
        `L${line} ${fit.id} 行數 ${fit.originalLines}→${fit.renderedLines}  字級 ${fit.startPx.toFixed(1)}→${fit.size.toFixed(1)}px` +
          `  fillRate ${fit.fillRate?.toFixed(2) ?? '-'}  ${fit.譯文}`,
      );
    }
  }
  out.push(`${out.length} / ${total} 框`);
  return out;
}

/**
 * 每個 overlay:show 蓋了什麼、沒蓋什麼。Balloon 只列數量（幾乎都蓋上），框外字（id 以 l 開頭）逐項列，
 * skipped 逐項列原因：unreadable 包括 OCR 信心太低被擋、LLM 自己回 unreadable 兩種，要對照 analyze 的 ocrConfidence 分。
 */
function shown(): string[] {
  const out: string[] = [];
  for (const { line, event, data } of records()) {
    if (event !== 'overlay:show') continue;
    const fits = data.fits as { id: string; 譯文: string }[];
    const skipped = (data.skipped ?? []) as { id: string; 譯文: string; unreadable?: boolean; sfx?: boolean }[];
    out.push(`L${line} ${String(data.pageHash).slice(0, 8)}  蓋上 ${fits.length}（Balloon ${fits.filter((f) => !f.id.startsWith('l')).length}）  沒蓋 ${skipped.length}`);
    for (const f of fits.filter((f) => f.id.startsWith('l'))) out.push(`   蓋上 ${f.id} ${f.譯文}`);
    for (const s of skipped) {
      const why = [s.unreadable && 'unreadable', s.sfx && 'sfx'].filter(Boolean).join('+') || '?';
      out.push(`   沒蓋 ${s.id} [${why}] ${s.譯文 || '(空)'}`);
    }
  }
  return out;
}

/** 一眼看得出不對勁、要逐筆列出來的事件（scan 重試、覆蓋層拆裝、長頁與條漫、錯誤）。 */
const NOTABLE = /^(scan:|overlay:(detach|reattach|removeLayers)$|overlaid:mismatch$|spread:unsplittable$|longPage:|strip:detected$|console-error$|exception$|[a-zA-Z]+:error$)/;
/** G1 要是 0 的事件；seriesGuess、notes 的錯誤不在清單的 G1 裡，但同樣要在 report 說明。 */
const ERRORS = /^(console-error|exception|analyze:error|translate:error|seriesGuess:error|notes:error)$/;

/**
 * check-site 清單的逐項證據：一行一筆，行號就是 report 裡的 L<n>。
 * 候選印 anchorId@x 寬×高（跨頁看先右後左、B1 數量），crop 印 pageHash 前 8 碼（B4 兩頁不同），
 * translate:request 印 priorPages 頁數（F3），overlay:show 印 truncated 與 skipped（E1）。
 */
function check(): string[] {
  const out: string[] = [];
  const short = (hash: unknown) => String(hash).slice(0, 8);
  const captures: number[] = [];
  const hidden: number[] = [];
  const errors = new Map<string, number[]>();
  let translated = 0;
  for (const { line, event, data, at } of records()) {
    if (ERRORS.test(event)) errors.set(event, [...(errors.get(event) ?? []), line]);
    switch (event) {
      case 'status':
        out.push(`L${line} status active=${data.active}`);
        break;
      case 'pageTurn':
        out.push(`L${line} pageTurn ${data.reasons.join(',')}`);
        break;
      case 'candidates': {
        const cands = (data.candidates as { anchorId: string; rect: { x: number; width: number; height: number } }[])
          .map((c) => `${c.anchorId}@${Math.round(c.rect.x)} ${Math.round(c.rect.width)}×${Math.round(c.rect.height)}`)
          .join(' ');
        const small = Array.isArray(data.small) ? data.small.length : data.small;
        out.push(`L${line} candidates [${cands}] small ${small ?? 0}`);
        break;
      }
      case 'capture':
        captures.push(at);
        break;
      case 'capture:finish':
        if (typeof data.overlayHiddenMs === 'number') hidden.push(data.overlayHiddenMs);
        break;
      case 'crop':
        out.push(
          `L${line} crop ${data.frame ?? ''} ${(data.pages as { anchorId: string; pageHash: string; subRect?: unknown }[])
            .map((p) => `${p.anchorId}:${short(p.pageHash)}${p.subRect ? ' sub' : ''}`)
            .join(' ')}`,
        );
        break;
      case 'job':
        if (data.event === 'start' || data.event === 'drop') out.push(`L${line} job ${data.event} ${short(data.pageHash)}`);
        break;
      case 'cache:hit':
      case 'cache:miss':
      case 'cache:noSeries':
        out.push(`L${line} ${event} ${short(data.pageHash ?? data.stripes?.map((s: { hash: string }) => s.hash).join('+'))}`);
        break;
      case 'translate:request':
        out.push(`L${line} translate:request priorPages ${data.input.priorPages.length}`);
        break;
      case 'translate:done':
        translated++;
        break;
      case 'overlay:show': {
        const truncated = (data.fits as { id: string; truncated?: boolean }[]).filter((f) => f.truncated).map((f) => f.id);
        const skipped = ((data.skipped ?? []) as { id: string; unreadable?: boolean; sfx?: boolean }[]).map(
          (s) => `${s.id}[${[s.unreadable && 'unreadable', s.sfx && 'sfx'].filter(Boolean).join('+') || '?'}]`,
        );
        out.push(`L${line} overlay:show ${short(data.pageHash)}${truncated.length ? `  TRUNCATED ${truncated.join(',')}` : ''}${skipped.length ? `  skipped ${skipped.join(' ')}` : ''}`);
        break;
      }
      default:
        if (NOTABLE.test(event)) out.push(`L${line} ${event} ${JSON.stringify(data).slice(0, 160)}`);
    }
  }
  const perSecond = Math.max(0, ...captures.map((t, i) => captures.slice(i).filter((u) => u - t < 1000).length));
  const avg = hidden.length ? hidden.reduce((a, b) => a + b, 0) / hidden.length : undefined;
  out.push(
    '',
    `C5 capture ${captures.length} 次，任一秒內最多 ${perSecond} 次`,
    `D2 overlayHiddenMs n=${hidden.length}${avg === undefined ? '' : ` 平均 ${Math.round(avg)} 最大 ${Math.round(Math.max(...hidden))}`}`,
    `Translated Pages（translate:done）${translated}`,
    `G1 錯誤事件 ${errors.size === 0 ? '無' : [...errors].map(([e, lines]) => `${e} ×${lines.length}（L${lines.join(',L')}）`).join('、')}`,
  );
  return out;
}

async function wait(event: string): Promise<string> {
  const deadline = Date.now() + Number(option('--timeout') ?? 60) * 1000;
  const count = Number(option('--count') ?? 1);
  while (Date.now() < deadline) {
    const hits = records().filter((r) => r.event.includes(event));
    if (hits.length >= count) return hits.slice(0, count).map((hit) => `L${hit.line} ${hit.event}`).join('\n');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  process.exitCode = 1;
  return `逾時：L${since} 之後不到 ${count} 筆 ${event}（目前 ${readFileSync(file, 'utf8').split('\n').length - 1} 行）`;
}

switch (args[0]) {
  case 'session':
    console.log(`${session}\n${join(DEBUG_DIR, session)}\n${readFileSync(file, 'utf8').split('\n').length - 1} 行`);
    break;
  case 'wait':
    console.log(await wait(args[1] ?? 'overlay:show'));
    break;
  case 'pairs':
    console.log(pairs().join('\n'));
    break;
  case 'context':
    console.log(context().join('\n'));
    break;
  case 'shrunk':
    console.log(shrunk().join('\n'));
    break;
  case 'shown':
    console.log(shown().join('\n'));
    break;
  case 'check':
    console.log(check().join('\n'));
    break;
  default:
    throw new Error(`未知指令 ${args[0]}；用法見 ${import.meta.filename} 開頭`);
}
