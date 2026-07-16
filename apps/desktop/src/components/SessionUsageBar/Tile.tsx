export function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-panel px-2.5 py-2">
      <div className="text-[10px] uppercase tracking-[0.05em] text-dim">{label}</div>
      <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums">{value}</div>
    </div>
  );
}
