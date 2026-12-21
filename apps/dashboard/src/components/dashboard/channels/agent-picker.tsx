import { Select } from "@attcos/ui/components/ui/select";
import { cn } from "@attcos/ui/lib/utils";
import { inputCls } from "./field";
import type { AgentItem } from "./types";

export function AgentPicker(props: {
  agents: AgentItem[];
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  allowNone?: boolean;
  label?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-600">
        {props.label ?? "Agent yang Membalas"}
      </span>
      <Select
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        disabled={props.disabled}
        className={inputCls}
      >
        {props.allowNone && <option value="">Nonaktif</option>}
        {props.agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
            {a.status !== "ACTIVE"
              ? ` (${a.status === "PAUSED" ? "Dijeda" : "Draft"})`
              : ""}
          </option>
        ))}
      </Select>
    </label>
  );
}
