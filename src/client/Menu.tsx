import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

/** A small popup menu that closes on Escape, on a click outside and after a choice. */
export function Menu({ children, onClose, style }: { children: ReactNode; onClose: () => void; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onClick = (e: MouseEvent) => !ref.current?.parentElement?.contains(e.target as Node) && onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="menu" role="menu" style={style} onClick={onClose}>
      {children}
    </div>
  );
}
