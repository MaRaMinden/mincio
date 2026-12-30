// PG-2: the wish to put the cursor into a page body, from the title. The editor is a lazily loaded
// chunk, so it may only be able to grant it a moment later; by then the user may be elsewhere.
import { useCallback, useEffect, useRef, useState } from "react";

/** `take()` says, once, whether the body should still get the cursor. */
export type BodyFocus = { take: () => boolean };

export function useBodyFocus(): [BodyFocus | null, () => void] {
  const [wish, setWish] = useState<BodyFocus | null>(null);
  const stop = useRef(() => {});
  useEffect(() => () => stop.current(), []);

  const ask = useCallback(() => {
    stop.current();
    let wanted = true;
    const drop = () => {
      wanted = false;
      window.removeEventListener("pointerdown", drop, true);
      window.removeEventListener("focusin", drop, true);
    };
    // A click or a focus anywhere else means the user has moved on.
    window.addEventListener("pointerdown", drop, true);
    window.addEventListener("focusin", drop, true);
    stop.current = drop;
    setWish({
      take: () => {
        const still = wanted;
        drop();
        return still;
      },
    });
  }, []);

  return [wish, ask];
}
