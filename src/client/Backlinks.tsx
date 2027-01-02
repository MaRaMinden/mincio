import { useEffect, useState } from "react";
import { Link } from "react-router";
import { displayTitle, hitContext, type TitleHit } from "../shared/pages.ts";
import { api } from "./api.ts";
import { onServerChange } from "./tree.ts";

/** PG-7: "Linked from": the pages and rows whose body links to this page, row or database. Hidden when there are none. */
export function Backlinks({ id }: { id: string }) {
  const [links, setLinks] = useState<TitleHit[]>([]);
  useEffect(() => {
    let latest = 0;
    const load = () => {
      // An answer to an older request must not replace the answer to a newer one; a failed one leaves the list.
      const mine = ++latest;
      void api<TitleHit[]>(`/api/pages/${id}/backlinks`).then((next) => mine === latest && setLinks(next), () => {});
    };
    load();
    const stop = onServerChange(load);
    return () => {
      latest = -1;
      stop();
    };
  }, [id]);

  if (!links.length) return null;
  return (
    <section className="backlinks" aria-labelledby="backlinks-title">
      <h2 id="backlinks-title">Linked from</h2>
      <ul>
        {links.map((link) => {
          const context = hitContext(link);
          return (
            <li key={link.id}>
              <Link to={`/p/${link.id}`}>{displayTitle(link.title)}</Link>
              {context && <span className="muted"> · {context}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
