import { esc } from "./shared.js";
const colors = [
  "#558fff",
  "#c5915e",
  "#8883d8",
  "#36a99a",
  "#c76f8e",
  "#a4b15f",
];
export function renderStudyPanes(
  container,
  studies,
  bars,
  selected,
  format,
  stamp,
) {
  const from = bars[0].time,
    to = bars.at(-1).time;
  const markup = studies
    .map((study) => {
      const points = study.values.filter((p) => p.time >= from && p.time <= to);
      const values = points.flatMap((p) =>
        study.fields.map((k) => p[k]).filter(Number.isFinite),
      );
      if (
        study.fields.some(
          (k) => k.endsWith("Histogram") || k.endsWith("_hist"),
        ) &&
        values.length
      )
        values.push(0);
      const relativeStrength = study.kind === "rsi";
      const min = relativeStrength ? 0 : Math.min(...values),
        max = relativeStrength ? 100 : Math.max(...values);
      const yForValue = (value) => 50 - ((value - min) / (max - min || 1)) * 42;
      const guides = relativeStrength
        ? [30, 70].map((value) => '<path stroke="currentColor" opacity=".35" stroke-dasharray="3 4" vector-effect="non-scaling-stroke" d="M0 ' +
            yForValue(value) + 'H1000"/>').join("")
        : "";
      const row = points.findLast((p) => p.time <= selected.time);
      const index = new Map(bars.map((b, i) => [b.time, i]));
      const paths = study.fields
        .map((k, j) => {
          if (k.endsWith("Histogram") || k.endsWith("_hist")) {
            const bottom = yForValue(0);
            const d = points
              .filter((p) => index.has(p.time) && Number.isFinite(p[k]))
              .map((p) => {
                const x = ((index.get(p.time) + 0.5) / bars.length) * 1000;
                return (
                  "M" +
                  x +
                  " " +
                  bottom +
                  "V" +
                  yForValue(p[k])
                );
              })
              .join(" ");
            return (
              '<path stroke="' +
              colors[j % colors.length] +
              '" stroke-width="' +
              Math.max(1, 650 / bars.length) +
              '" d="' +
              d +
              '"/>'
            );
          }
          let prev = -2;
          const d = points
            .map((p) => {
              const i = index.get(p.time);
              if (i === undefined || !Number.isFinite(p[k])) return "";
              const move = prev + 1 === i ? "L" : "M";
              prev = i;
              return (
                move +
                (((i + 0.5) / bars.length) * 1000).toFixed(2) +
                " " +
                yForValue(p[k]).toFixed(2)
              );
            })
            .join(" ");
          return (
            '<path vector-effect="non-scaling-stroke" fill="none" stroke="' +
            colors[j % colors.length] +
            '" d="' +
            d +
            '"/>'
          );
        })
        .join("");
      return (
        '<section class="studyPane"><strong>' +
        esc(study.title) +
        "</strong> <small>" +
        (study.local
          ? "Tick updates"
          : study.refreshError
            ? "Refresh paused · " + esc(study.refreshError)
            : "Updates each bar") +
        " · " +
        esc(stamp(study.values.at(-1)?.time)) +
        '</small><div class="studyRead">' +
        study.fields
          .map(
            (k, i) =>
              '<span style="color:' +
              colors[i % colors.length] +
              '">' +
              esc(study.local ? (k.slice(study.id.length)||"Value") : k.replaceAll("_"," ")) +
              " " +
              esc(relativeStrength && Number.isFinite(row?.[k]) ? Number(row[k].toFixed(2)) : format(row?.[k])) +
              "</span>",
          )
          .join("") +
        "</div>" +
        (study.group === "Overlap studies"
          ? ""
          : values.length
            ? '<svg viewBox="0 0 1000 58" preserveAspectRatio="none" role="img" aria-label="' +
              esc(study.title) +
              '">' +
              guides + paths +
              "</svg>"
            : "<small>No observations in this range</small>") +
        "</section>"
      );
    })
    .join("");
  if (container._studyMarkup !== markup) {
    container.innerHTML = markup;
    container._studyMarkup = markup;
  }
}
