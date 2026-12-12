/**
 * 畫面上的 Page 照閱讀順序排，並標出每頁在 Spread 裡的哪一邊（spec #70）。side panel 的頁首與全站狀態都用它。
 */
import type { PageView, Rect } from './messages.ts';

/** Page 在 Spread 裡的哪一邊；undefined＝不是 Spread。 */
export type SpreadSide = 'right' | 'left';

export type OrderedPage = { page: PageView; side: SpreadSide | undefined };

/** Page 在畫面上的範圍（CSS px）：anchor rect 再套上 subRect。 */
function pageBox({ rect, subRect }: PageView): Rect {
  if (!subRect) return rect;
  return { x: rect.x + subRect.x * rect.width, y: rect.y + subRect.y * rect.height, width: subRect.w * rect.width, height: subRect.h * rect.height };
}

/** 高度差、上下錯開、中間的空隙或重疊，最多是較小那頁的這個比例。 */
const TOLERANCE = 0.1;

/** 兩個 Page 在畫面上一樣高、同一排、左右緊貼。 */
function sideBySide(a: Rect, b: Rect): boolean {
  const [left, right] = a.x <= b.x ? [a, b] : [b, a];
  const height = Math.min(a.height, b.height);
  const gap = right.x - (left.x + left.width);
  return (
    Math.abs(a.height - b.height) <= height * TOLERANCE &&
    Math.abs(a.y - b.y) <= height * TOLERANCE &&
    Math.abs(gap) <= Math.min(a.width, b.width) * TOLERANCE
  );
}

/**
 * Spread 是讀者看到的兩頁並排（GLOSSARY），不管網站用一張圖還是兩個元素放：在畫面上左右緊貼、一樣大的兩個 Page 就是。
 * 右邊那頁是右頁、排在前面（日漫由右往左讀），不依賴 SW 給的順序；其他 Page 照 SW 的順序。
 * 同一個 anchor 切出的兩頁靠 subRect 分出位置；分不出（沒有 subRect，兩頁範圍重疊）就不是 Spread。單頁去黑邊後的 subRect 只有一頁，也不是。
 */
export function readingOrder(pages: PageView[]): OrderedPage[] {
  const boxes = new Map(pages.map((page) => [page, pageBox(page)]));
  const paired = new Set<PageView>();
  return pages.flatMap((page): OrderedPage[] => {
    if (paired.has(page)) return [];
    const box = boxes.get(page)!;
    const partner = pages.find((other) => other !== page && !paired.has(other) && sideBySide(box, boxes.get(other)!));
    if (!partner) return [{ page, side: undefined }];
    paired.add(page).add(partner);
    const [right, left] = box.x > boxes.get(partner)!.x ? [page, partner] : [partner, page];
    return [
      { page: right, side: 'right' },
      { page: left, side: 'left' },
    ];
  });
}
