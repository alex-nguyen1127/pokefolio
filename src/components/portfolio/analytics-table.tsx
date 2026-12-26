"use client";

import { useId, useState, type ReactNode } from "react";
import { linkClass } from "../cards/styles";

/** "Show as table": the chart's own rows, scrolling inside its box and never the page. */
export function ChartTable({ caption, columns, rows }: {
  caption: string; columns: string[]; rows: { key: string; cells: ReactNode[] }[];
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-4">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} aria-label={`${open ? "Hide table" : "Show as table"}: ${caption}`} className={linkClass}>
        {open ? "Hide table" : "Show as table"}
      </button>
      <div id={id} hidden={!open}>
        {open && (
          <div role="region" aria-label={`${caption} table`} tabIndex={0} className="mt-3 max-h-96 overflow-auto rounded-xl border border-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">
            <table className="w-full text-left text-sm">
              <caption className="px-3 py-2 text-left font-medium">{caption}</caption>
              <thead className="border-b border-slate-200 text-xs text-slate-600">
                <tr>{columns.map(label => <th key={label} scope="col" className="px-3 py-2 font-medium">{label}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map(({ key, cells: [first, ...rest] }) => (
                  <tr key={key} className="border-b border-slate-100 align-top last:border-0">
                    <th scope="row" className="whitespace-nowrap px-3 py-2 font-normal">{first}</th>
                    {rest.map((cell, index) => <td key={index} className="whitespace-nowrap px-3 py-2">{cell}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
