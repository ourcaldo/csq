import type { ScenarioGraph, ScenarioNode } from "@attcos/core/types/scenario";
import { CLOUD_API_WINDOW_MS } from "@attcos/core/lib/inbox";

// Graph validation at activate/save time. A malformed graph must never reach the
// runtime - the engine assumes a valid DAG. Returns errors (block activation)
// and warnings (shown but non-blocking). `cloudApi` controls the 24h send-window
// warning: only relevant for Cloud API tenants (Baileys has no window).
export type ValidationResult = {
  errors: string[];
  warnings: string[];
};

export function validateScenarioGraph(
  graph: ScenarioGraph,
  opts: { cloudApi: boolean }
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const nodes = graph.nodes;
  const edges = graph.edges;

  if (nodes.length === 0) {
    return { errors: ["Graph kosong - tambahkan minimal satu node."], warnings };
  }
  if (nodes.length > 200) errors.push("Graph maksimal 200 node.");
  if (edges.length > 400) errors.push("Graph maksimal 400 edge.");

  const byId = new Map<string, ScenarioNode>();
  for (const n of nodes) {
    if (byId.has(n.id)) errors.push(`Node id duplikat: ${n.id}.`);
    byId.set(n.id, n);
  }

  // Edges reference existing nodes.
  for (const e of edges) {
    if (!byId.has(e.source)) errors.push(`Edge ${e.id} menunjuk node sumber tidak ada: ${e.source}.`);
    if (!byId.has(e.target)) errors.push(`Edge ${e.id} menunjuk node tujuan tidak ada: ${e.target}.`);
  }

  // Exactly one trigger.
  const triggers = nodes.filter((n) => n.type === "trigger");
  if (triggers.length === 0) errors.push("Tidak ada node trigger.");
  if (triggers.length > 1) errors.push("Hanya boleh ada satu node trigger.");
  const trigger = triggers[0];

  // Trigger cross-field requirements.
  if (trigger && trigger.data.triggerType === "ON_TAG_ADDED" && !trigger.data.tagName) {
    errors.push("Trigger ON_TAG_ADDED memerlukan nama tag.");
  }
  if (trigger && trigger.data.triggerType === "ON_SCHEDULE" && !trigger.data.scheduleTime) {
    errors.push("Trigger ON_SCHEDULE memerlukan jam (HH:MM).");
  }
  if (trigger && trigger.data.triggerType === "ON_NO_REPLY" && !trigger.data.noReplyAfterMinutes) {
    errors.push("Trigger ON_NO_REPLY memerlukan durasi tanpa balasan (menit).");
  }

  // At least one end node.
  const hasEnd = nodes.some((n) => n.type === "end");
  if (!hasEnd) errors.push("Tidak ada node End - setiap cabang harus berakhir di End.");

  // Outgoing edges per node.
  const outBySource = new Map<string, typeof edges>();
  for (const edge of edges) {
    const list = outBySource.get(edge.source);
    if (list) list.push(edge);
    else outBySource.set(edge.source, [edge]);
  }
  const outEdges = (id: string) => outBySource.get(id) ?? [];
  for (const n of nodes) {
    const outs = outEdges(n.id);
    if (n.type === "end") {
      if (outs.length > 0) errors.push(`Node End (${n.id}) tidak boleh memiliki edge keluar.`);
      continue;
    }
    if (outs.length === 0) {
      errors.push(`Node ${n.type} (${n.id}) tidak terhubung ke node lain.`);
    }
    // Condition must branch on both handles.
    if (n.type === "condition") {
      const hasTrue = outs.some((e) => e.sourceHandle === "true");
      const hasFalse = outs.some((e) => e.sourceHandle === "false");
      if (!hasTrue) errors.push(`Node condition (${n.id}) tidak memiliki cabang "true".`);
      if (!hasFalse) errors.push(`Node condition (${n.id}) tidak memiliki cabang "false".`);
    }
    // Menu must have exactly one outgoing edge per option, keyed by option id.
    if (n.type === "menu") {
      const ids = n.data.options.map((o) => o.id);
      const unique = new Set(ids);
      if (unique.size !== ids.length) {
        errors.push(`Node menu (${n.id}) memiliki id pilihan duplikat.`);
      }
      for (const id of unique) {
        const count = outs.filter((e) => e.sourceHandle === id).length;
        if (count === 0) {
          errors.push(`Node menu (${n.id}) tidak memiliki cabang untuk pilihan "${id}".`);
        }
        if (count > 1) {
          errors.push(`Node menu (${n.id}) memiliki lebih dari satu edge untuk pilihan "${id}".`);
        }
      }
      const unknown = outs.filter(
        (e) => !e.sourceHandle || !unique.has(e.sourceHandle)
      );
      if (unknown.length > 0) {
        errors.push(`Node menu (${n.id}) memiliki edge dengan handle pilihan tidak dikenal.`);
      }
    }
    // Non-condition/menu nodes must have a single plain outgoing edge.
    if (n.type !== "condition" && n.type !== "menu" && outs.length > 1) {
      errors.push(`Node ${n.type} (${n.id}) hanya boleh memiliki satu edge keluar.`);
    }
  }

  // Cycle detection (DAG) + reachability from trigger, via DFS coloring.
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map<string, number>();
  for (const n of nodes) color.set(n.id, WHITE);

  let cycleFound = false;
  function dfs(id: string): void {
    const c = color.get(id);
    if (c === GRAY) {
      cycleFound = true;
      return;
    }
    if (c === BLACK) return;
    color.set(id, GRAY);
    for (const e of outEdges(id)) {
      if (byId.has(e.target)) dfs(e.target);
      if (cycleFound) return;
    }
    color.set(id, BLACK);
  }
  if (trigger) dfs(trigger.id);
  if (cycleFound) {
    errors.push("Graph memiliki siklus - scenario harus berupa DAG (tanpa loop).");
  }

  // Reachability: every node must be reachable from the trigger (no dangling).
  if (trigger) {
    const reachable = new Set<string>();
    function reach(id: string): void {
      if (reachable.has(id)) return;
      reachable.add(id);
      for (const e of outEdges(id)) {
        if (byId.has(e.target)) reach(e.target);
      }
    }
    reach(trigger.id);
    for (const n of nodes) {
      if (!reachable.has(n.id)) {
        errors.push(`Node ${n.type} (${n.id}) tidak terjangkau dari trigger.`);
      }
    }

    // Every reachable non-end node must eventually reach an end node.
    const reachesEnd = new Map<string, boolean>();
    function canReachEnd(id: string): boolean {
      const memo = reachesEnd.get(id);
      if (memo !== undefined) return memo;
      const node = byId.get(id);
      if (node?.type === "end") {
        reachesEnd.set(id, true);
        return true;
      }
      // Tentative false to break cycles (already errored above if cyclic).
      reachesEnd.set(id, false);
      let ok = false;
      for (const e of outEdges(id)) {
        if (byId.has(e.target) && canReachEnd(e.target)) ok = true;
      }
      reachesEnd.set(id, ok);
      return ok;
    }
    for (const id of reachable) {
      const node = byId.get(id);
      if (node && node.type !== "end" && !canReachEnd(id)) {
        errors.push(`Node ${node.type} (${id}) tidak mencapai node End.`);
      }
    }
  }

  // 24h window warning (Cloud API only): if a Send or AI-generated send sits
  // behind Waits summing to >= 24h along any path, the runtime will skip it
  // (window closed). Warn at build time so the owner knows. This is heuristic -
  // the real check is at send time against the customer's last inbound timestamp.
  if (opts.cloudApi && trigger) {
    const reachable = new Set<string>();
    const stack = [trigger.id];
    while (stack.length > 0) {
      const id = stack.pop();
      if (!id || reachable.has(id)) continue;
      reachable.add(id);
      for (const edge of outEdges(id)) {
        if (byId.has(edge.target)) stack.push(edge.target);
      }
    }
    const indegree = new Map<string, number>();
    for (const id of reachable) indegree.set(id, 0);
    for (const id of reachable) {
      for (const edge of outEdges(id)) {
        if (reachable.has(edge.target)) {
          indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
        }
      }
    }
    const maxWait = new Map<string, number>();
    maxWait.set(trigger.id, 0);
    const queue: string[] = [];
    for (const [id, degree] of indegree) {
      if (degree === 0) queue.push(id);
    }
    while (queue.length > 0) {
      const id = queue.shift();
      if (!id) continue;
      const node = byId.get(id);
      if (!node) continue;
      let wait = maxWait.get(id) ?? 0;
      if (node.type === "wait") wait += node.data.durationMs;
      if (
        (node.type === "send" || node.type === "ai" || node.type === "menu") &&
        wait >= CLOUD_API_WINDOW_MS
      ) {
        warnings.push(
          `Node ${
            node.type === "send"
              ? "Kirim Pesan"
              : node.type === "ai"
                ? "Pesan AI"
                : "Kirim Pilihan"
          } (${id}) mungkin melewati jendela 24 jam Cloud API dan akan dilewati saat runtime.`
        );
      }
      for (const edge of outEdges(id)) {
        if (!reachable.has(edge.target)) continue;
        maxWait.set(edge.target, Math.max(maxWait.get(edge.target) ?? 0, wait));
        const next = (indegree.get(edge.target) ?? 1) - 1;
        indegree.set(edge.target, next);
        if (next === 0) queue.push(edge.target);
      }
    }
  }

  // Scheduled-blast window warning (Cloud API only): an ON_SCHEDULE scenario
  // messages customers who may not have written within 24h - most sends will
  // be skipped by the runtime window. Templates are the compliant path for
  // out-of-window outreach; warn so the owner knows what to expect.
  if (opts.cloudApi && trigger && trigger.data.triggerType === "ON_SCHEDULE") {
    const hasSend = nodes.some(
      (n) => n.type === "send" || n.type === "ai" || n.type === "menu"
    );
    if (hasSend) {
      warnings.push(
        "Pemicu Jadwal mengirim ke pelanggan yang mungkin sudah melewati jendela 24 jam Cloud API - pesan tersebut akan dilewati saat runtime (dicatat di audit)."
      );
    }
  }

  return { errors, warnings };
}
