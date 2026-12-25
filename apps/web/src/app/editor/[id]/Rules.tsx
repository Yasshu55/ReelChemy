"use client";

import { useEffect, useState } from "react";
import { sessionClient } from "@/lib/session-client";
import type { StyleRuleView } from "@/lib/style-rules";

/** What the user always wants in this style. Read again after every answer of the AI. */
export function Rules({ styleId, answers }: { styleId: string; answers: number }) {
  const [rules, setRules] = useState<StyleRuleView[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let isOpen = true;
    const read = async () => {
      const response = await sessionClient().apiFetch("/api/style-rules");
      if (!response.ok) return;
      const found = (await response.json()) as { rules: StyleRuleView[] };
      if (isOpen) setRules(found.rules);
    };
    // Without the list everything else still works.
    read().catch(() => undefined);
    return () => {
      isOpen = false;
    };
  }, [answers]);

  const own = rules.filter((rule) => rule.styleId === styleId);
  if (own.length === 0) return null;
  const forget = async (id: string) => {
    const response = await sessionClient().apiFetch(`/api/style-rules/${id}`, { method: "DELETE" }).catch(() => null);
    const isGone = response !== null && (response.ok || response.status === 404);
    setFailed(!isGone);
    if (isGone) setRules((all) => all.filter((rule) => rule.id !== id));
  };
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3 text-sm">
      <h3 className="text-muted">Always in this style</h3>
      <ul aria-label="Always in this style" className="flex flex-col gap-1">
        {own.map(({ id, rule }) => (
          <li key={id} className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words">{rule}</span>
            <button type="button" className="shrink-0 underline" aria-label={`Forget: ${rule}`} onClick={() => void forget(id)}>
              Forget
            </button>
          </li>
        ))}
      </ul>
      {failed && <p role="alert" className="text-bad">That could not be removed. Please try again.</p>}
    </div>
  );
}
