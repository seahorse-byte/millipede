import { createQuery } from "@tanstack/solid-query";
import { For, Show, createSignal } from "solid-js";
import {
  fetchManagerQuestions,
  fetchSourceFreshness,
  type ManagerQuestion,
  type OverallFreshness,
  type SignalMetric,
  type SourceFreshness,
} from "../api/client";

const WINDOWS = [30, 90] as const;

const OVERALL_BADGE: Record<OverallFreshness, string> = {
  fresh: "badge--easy",
  partial: "badge--medium",
  blocked: "badge--hard",
  unknown: "badge--muted",
};

const SOURCE_BADGE: Record<SourceFreshness["status"], string> = {
  fresh: "badge--easy",
  stale: "badge--medium",
  empty: "badge--hard",
};

export function formatMetricValue(metric: SignalMetric): string {
  if (metric.value == null) return "—";
  switch (metric.unit) {
    case "ratio":
      return `${(metric.value * 100).toFixed(0)}%`;
    case "hours":
      return `${metric.value.toFixed(1)} h`;
    case "days":
      return `${metric.value.toFixed(1)} d`;
    case "count":
      return String(Math.round(metric.value));
  }
}

export function formatAge(hours: number | null): string {
  if (hours == null) return "—";
  if (hours < 1) return `${Math.round(hours * 60)} min ago`;
  if (hours < 48) return `${hours.toFixed(1)} h ago`;
  return `${(hours / 24).toFixed(1)} d ago`;
}

export function formatCoverage(coverage: number | null, sample: number): string {
  if (coverage == null) {
    return `not enough data yet (n=${sample}); assign areas in config/team-sources.json`;
  }
  return `${(coverage * 100).toFixed(0)}% of PRs carry an area (n=${sample})`;
}

function QuestionCard(props: { question: ManagerQuestion }) {
  return (
    <article class="panel">
      <div class="panel-head">
        <h3>{props.question.title}</h3>
        <span class={`badge ${props.question.status === "parked" ? "badge--muted" : "badge--easy"}`}>
          {props.question.status === "parked" ? "parked" : "live"}
        </span>
      </div>
      <p class="panel-sub">{props.question.question}</p>
      <div class="table-wrap">
        <table class="htb-table">
          <thead>
            <tr>
              <th>Signal</th>
              <th>Value</th>
              <th>Sample</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            <For each={props.question.metrics}>
              {(metric) => (
                <tr>
                  <td>{metric.label}</td>
                  <td class="mono">{formatMetricValue(metric)}</td>
                  <td class="mono">{metric.sample}</td>
                  <td class="dim">{metric.note ?? ""}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </article>
  );
}

export function Leadership() {
  const [days, setDays] = createSignal<number>(30);

  const freshnessQuery = createQuery(() => ({
    queryKey: ["source-freshness"],
    queryFn: () => fetchSourceFreshness(),
    refetchInterval: 30_000,
    suspense: false,
  }));

  const questionsQuery = createQuery(() => ({
    queryKey: ["manager-questions", days()],
    queryFn: () => fetchManagerQuestions(days()),
    refetchInterval: 30_000,
    suspense: false,
  }));

  return (
    <div class="page-stack">
      <Show when={freshnessQuery.isError || questionsQuery.isError}>
        <div class="alert alert--danger" role="alert">
          <p>
            <strong>Analyzer unreachable.</strong> Leadership signals need{" "}
            <code class="mono">:8082</code> running.
          </p>
        </div>
      </Show>

      <section class="panel" aria-label="Source freshness">
        <div class="panel-head">
          <h3>Data freshness</h3>
          <Show when={freshnessQuery.data}>
            {(data) => (
              <span class={`badge ${OVERALL_BADGE[data().overall]}`}>
                overall: {data().overall}
              </span>
            )}
          </Show>
        </div>
        <p class="panel-sub">
          Each stream (source plus event type, e.g. github:pr and github:ci) is judged on its own.
          A run is only fully fresh when every expected stream is fresh. Stale means the newest
          event is older than the threshold.
        </p>
        <Show when={freshnessQuery.data}>
          {(data) => (
            <div class="table-wrap">
              <table class="htb-table">
                <thead>
                  <tr>
                    <th>Stream</th>
                    <th>Expected</th>
                    <th>Status</th>
                    <th>Events</th>
                    <th>Latest</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={data().sources}>
                    {(source) => (
                      <tr>
                        <td class="mono">{source.stream}</td>
                        <td>{source.expected ? "yes" : "no"}</td>
                        <td>
                          <span class={`badge ${SOURCE_BADGE[source.status]}`}>{source.status}</span>
                        </td>
                        <td class="mono">{source.events}</td>
                        <td class="dim">{formatAge(source.age_hours)}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          )}
        </Show>
      </section>

      <section class="panel" aria-label="Leadership questions">
        <div class="panel-head">
          <h3>Window</h3>
          <div class="panel-filters">
            <For each={WINDOWS}>
              {(option) => (
                <button
                  type="button"
                  class={`badge ${days() === option ? "badge--easy" : "badge--muted"}`}
                  aria-pressed={days() === option}
                  onClick={() => setDays(option)}
                >
                  {option}d
                </button>
              )}
            </For>
          </div>
        </div>
        <Show when={questionsQuery.data}>
          {(data) => (
            <p class="panel-sub">
              Area coverage:{" "}
              {formatCoverage(data().coverage.area_coverage, data().coverage.area_coverage_sample)}
            </p>
          )}
        </Show>
      </section>

      <Show when={questionsQuery.isLoading}>
        <div class="alert alert--info">Computing leadership signals…</div>
      </Show>

      <For each={questionsQuery.data?.questions ?? []}>
        {(question) => <QuestionCard question={question} />}
      </For>
    </div>
  );
}
