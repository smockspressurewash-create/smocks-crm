// A number box you can clear while typing (owner report, Will 2026-12-04:
// "I'm trying to delete the five to go to 10, but it makes it keep it
// there"). The old boxes did `Number(value) || default` on every keystroke,
// so emptying the box snapped the default straight back in. This one keeps
// what was typed, saves each valid number as you go, and only falls back to
// the default (or blank, for "no limit" boxes) when you leave the box.
import React, { useState } from "react";
import { GInput } from "./GInput";

type Props = {
  value: number | string | null | undefined;
  onCommit: (n: number) => void;
  fallback: number;          // used when the box is left empty
  min?: number;
  max?: number;
  blankWhenZero?: boolean;   // "Leave blank for no limit" boxes: 0 shows as empty
  [rest: string]: any;
};

export function DraftNumberInput({ value, onCommit, fallback, min = 0, max, blankWhenZero, ...rest }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const stored = value === null || value === undefined || value === "" ? "" : (blankWhenZero && Number(value) === 0 ? "" : String(value));
  const ok = (n: number) => Number.isFinite(n) && n >= min && (max === undefined || n <= max);
  return (
    <GInput
      {...rest}
      type="number"
      inputMode={rest.inputMode || "decimal"}
      min={min}
      max={max}
      value={draft ?? stored}
      onChange={(e: any) => {
        const v = e.target.value;
        setDraft(v);
        if (v.trim() !== "" && ok(Number(v))) onCommit(Number(v));
      }}
      onBlur={(e: any) => {
        if (draft !== null) {
          const n = Number(draft);
          if (draft.trim() === "" || !Number.isFinite(n)) onCommit(fallback);
          else if (!ok(n)) onCommit(Math.min(max ?? Infinity, Math.max(min, n)));
          setDraft(null);
        }
        rest.onBlur?.(e);
      }}
    />
  );
}
