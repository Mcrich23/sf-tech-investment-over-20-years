const DATA_URL = "data/greater_silicon_valley_20yr_sector_comparison.csv";

const SERIES_META = {
  "AI companies": {
    color: "#2563eb",
    detail: "Generative AI plus other AI companies. Overlaps with industry sectors.",
  },
  "Internet / online platforms": {
    color: "#111827",
    detail: "Web apps, e-commerce, and online platforms.",
  },
  Healthcare: {
    color: "#059669",
    detail: "Medical care, devices, drug development, and health services.",
  },
  "Computer hardware & services": {
    color: "#7c3aed",
    detail: "Devices, networking, and IT services.",
  },
  "Software outside internet/mobile": {
    color: "#f97316",
    detail: "Software not classified as Internet or mobile.",
  },
  Cleantech: {
    color: "#0f766e",
    detail: "Renewables, storage, EVs, and climate technology.",
  },
};

const state = {
  rows: [],
  series: {},
  pivotRows: [],
  active: new Set(Object.keys(SERIES_META)),
  hover: null,
  animationProgress: 1,
  animationFrame: null,
};

const canvas = document.querySelector("#investmentChart");
const ctx = canvas.getContext("2d");
const tooltip = document.querySelector("#tooltip");
const controls = document.querySelector("#seriesControls");
const filterInput = document.querySelector("#tableFilter");
const table = document.querySelector("#dataTable");

function parseCsv(text) {
  const rows = [];
  let field = "";
  let row = [];
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (char === '"' && quoted && next === '"') {
      field += '"';
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(field);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }

  const [headers, ...records] = rows;
  return records.map((record) =>
    Object.fromEntries(headers.map((header, index) => [header, record[index] ?? ""]))
  );
}

function formatBillions(value) {
  const number = Number(value);
  if (number === 0) return "$0";
  if (number >= 10) return `$${number.toFixed(0)}B`;
  if (number >= 1) return `$${number.toFixed(1)}B`;
  return `$${number.toFixed(3)}B`;
}

function groupSeries(rows) {
  const grouped = {};
  rows.forEach((row) => {
    const name = row.series;
    if (!grouped[name]) grouped[name] = [];
    grouped[name].push({
      year: Number(row.year),
      value: Number(row.value_usd_billions),
      status: row.status,
      notes: row.notes,
    });
  });
  Object.values(grouped).forEach((items) => items.sort((a, b) => a.year - b.year));
  return grouped;
}

function pivotRows(rows) {
  const byYear = {};
  rows.forEach((row) => {
    const year = row.year;
    if (!byYear[year]) byYear[year] = { year };
    byYear[year][row.series] = Number(row.value_usd_billions);
  });
  return Object.values(byYear).sort((a, b) => Number(a.year) - Number(b.year));
}

function niceMax(value) {
  if (!Number.isFinite(value) || value <= 0) return 10;
  const padded = value * 1.12;
  const magnitude = 10 ** Math.floor(Math.log10(padded));
  const normalized = padded / magnitude;
  const nice =
    normalized <= 1 ? 1 :
    normalized <= 2 ? 2 :
    normalized <= 5 ? 5 :
    10;
  return nice * magnitude;
}

function yTicks(maxValue) {
  const step = niceMax(maxValue) / 5;
  return Array.from({ length: 6 }, (_, index) => index * step);
}

function chartBounds() {
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return {
    width: rect.width,
    height: rect.height,
    left: 64,
    right: 92,
    top: 30,
    bottom: 54,
  };
}

function chartModel() {
  const box = chartBounds();
  const innerWidth = box.width - box.left - box.right;
  const innerHeight = box.height - box.top - box.bottom;
  const years = Array.from(new Set(state.rows.map((row) => Number(row.year)))).sort((a, b) => a - b);
  const activeValues = Object.entries(state.series)
    .filter(([name]) => state.active.has(name))
    .flatMap(([, points]) => points.map((point) => point.value));
  const maxValue = niceMax(Math.max(...activeValues));
  const ticks = yTicks(maxValue);

  ctx.clearRect(0, 0, box.width, box.height);
  ctx.font = "13px Arial";
  ctx.textBaseline = "middle";

  function xForYear(year) {
    return box.left + ((year - years[0]) / (years[years.length - 1] - years[0])) * innerWidth;
  }

  function yForValue(value) {
    return box.top + innerHeight - (value / maxValue) * innerHeight;
  }

  return { box, innerWidth, innerHeight, years, maxValue, ticks, xForYear, yForValue };
}

function drawPartialLine(points, progress) {
  if (points.length < 2 || progress <= 0) return;
  const totalSegments = points.length - 1;
  const visibleSegments = progress * totalSegments;
  const completeSegments = Math.floor(visibleSegments);
  const partial = visibleSegments - completeSegments;

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i <= completeSegments && i < points.length; i += 1) {
    ctx.lineTo(points[i].x, points[i].y);
  }
  if (completeSegments + 1 < points.length) {
    const from = points[completeSegments];
    const to = points[completeSegments + 1];
    ctx.lineTo(from.x + (to.x - from.x) * partial, from.y + (to.y - from.y) * partial);
  }
  ctx.stroke();
}

function visiblePointsForYear(year) {
  return Object.entries(state.series)
    .filter(([name]) => state.active.has(name))
    .map(([name, points]) => {
      const point = points.find((item) => item.year === year);
      if (!point) return null;
      return { ...point, name, color: SERIES_META[name]?.color ?? "#111827" };
    })
    .filter(Boolean)
    .sort((a, b) => b.value - a.value);
}

function drawHover(model) {
  if (!state.hover || state.active.size === 0) return;
  const year = state.hover.year;
  const x = model.xForYear(year);
  const values = visiblePointsForYear(year);

  ctx.save();
  ctx.strokeStyle = "rgba(37, 99, 235, 0.45)";
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(x, model.box.top);
  ctx.lineTo(x, model.box.top + model.innerHeight);
  ctx.stroke();
  ctx.setLineDash([]);

  values.forEach((point) => {
    const y = model.yForValue(point.value);
    ctx.fillStyle = point.color;
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.stroke();
  });
  ctx.restore();
}

function drawChart(progress = state.animationProgress) {
  const model = chartModel();
  const { box, innerWidth, innerHeight, years, ticks, xForYear, yForValue } = model;

  ctx.strokeStyle = "#dbe3ee";
  ctx.lineWidth = 1;
  ticks.forEach((tick) => {
    const y = yForValue(tick);
    ctx.beginPath();
    ctx.moveTo(box.left, y);
    ctx.lineTo(box.left + innerWidth, y);
    ctx.stroke();
    ctx.fillStyle = "#5d6b82";
    ctx.textAlign = "right";
    ctx.fillText(formatBillions(tick).replace("B", ""), box.left - 12, y);
  });

  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(box.left, box.top);
  ctx.lineTo(box.left, box.top + innerHeight);
  ctx.lineTo(box.left + innerWidth, box.top + innerHeight);
  ctx.stroke();

  years.forEach((year) => {
    const x = xForYear(year);
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, box.top + innerHeight);
    ctx.lineTo(x, box.top + innerHeight + 6);
    ctx.stroke();
    if (year % 2 === 0 || year === years[years.length - 1]) {
      ctx.fillStyle = "#5d6b82";
      ctx.textAlign = "center";
      ctx.fillText(String(year), x, box.top + innerHeight + 24);
    }
  });

  state.hitPoints = [];
  if (state.active.size === 0) {
    ctx.fillStyle = "#5d6b82";
    ctx.textAlign = "center";
    ctx.font = "15px Arial";
    ctx.fillText("Select at least one series to draw the chart.", box.left + innerWidth / 2, box.top + innerHeight / 2);
    return;
  }

  Object.entries(state.series).forEach(([name, points]) => {
    if (!state.active.has(name)) return;
    const color = SERIES_META[name]?.color ?? "#111827";
    const plotted = points.map((point) => ({
      ...point,
      x: xForYear(point.year),
      y: yForValue(point.value),
    }));
    ctx.strokeStyle = color;
    ctx.lineWidth = name === "AI companies" ? 3 : 2.5;
    drawPartialLine(plotted, progress);

    const visiblePointCount = Math.max(1, Math.floor(1 + (points.length - 1) * progress));
    plotted.slice(0, visiblePointCount).forEach((point) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      state.hitPoints.push({ ...point, name, color });
    });

    if (progress >= 0.98) {
      const last = plotted[plotted.length - 1];
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.font = "700 13px Arial";
      ctx.fillText(formatBillions(last.value), last.x + 8, last.y);
      ctx.font = "13px Arial";
    }
  });

  if (progress >= 0.98) drawHover(model);
}

function startChartAnimation() {
  if (state.animationFrame) cancelAnimationFrame(state.animationFrame);
  const start = performance.now();
  const duration = 850;
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReducedMotion) {
    state.animationProgress = 1;
    drawChart(1);
    return;
  }

  function tick(now) {
    const raw = Math.min(1, (now - start) / duration);
    state.animationProgress = 1 - (1 - raw) ** 3;
    drawChart(state.animationProgress);
    if (raw < 1) state.animationFrame = requestAnimationFrame(tick);
  }
  state.animationFrame = requestAnimationFrame(tick);
}

function renderControls() {
  controls.innerHTML = "";
  Object.entries(SERIES_META).forEach(([name, meta]) => {
    const label = document.createElement("label");
    label.className = "series-toggle";
    label.innerHTML = `
      <input type="checkbox" checked value="${name}">
      <span>
        <strong><i class="swatch" style="background:${meta.color}"></i>${name}</strong>
        <span>${meta.detail}</span>
      </span>
    `;
    label.querySelector("input").addEventListener("change", (event) => {
      if (event.target.checked) state.active.add(name);
      else state.active.delete(name);
      state.hover = null;
      showTooltip(null);
      startChartAnimation();
    });
    controls.appendChild(label);
  });
}

function renderTable(rows) {
  const headers = ["year", ...Object.keys(SERIES_META)];
  table.querySelector("thead").innerHTML = `<tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>`;
  table.querySelector("tbody").innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td>${row.year}</td>
          ${Object.keys(SERIES_META)
            .map((seriesName) => `<td>${row[seriesName] === undefined ? "" : Number(row[seriesName]).toFixed(3)}</td>`)
            .join("")}
        </tr>
      `
    )
    .join("");
}

function filterTable() {
  const query = filterInput.value.trim().toLowerCase();
  if (!query) {
    renderTable(state.pivotRows);
    return;
  }
  renderTable(
    state.pivotRows.filter((row) =>
      Object.values(row).some((value) => String(value).toLowerCase().includes(query))
    )
  );
}

function yearFromPointer(event) {
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const years = Array.from(new Set(state.rows.map((row) => Number(row.year)))).sort((a, b) => a - b);
  const left = 64;
  const right = 92;
  const innerWidth = rect.width - left - right;
  if (x < left - 12 || x > left + innerWidth + 12) return null;
  const rawYear = years[0] + ((x - left) / innerWidth) * (years[years.length - 1] - years[0]);
  return years.reduce((best, year) => Math.abs(year - rawYear) < Math.abs(best - rawYear) ? year : best, years[0]);
}

function showTooltip(year, event) {
  if (!year || state.active.size === 0) {
    tooltip.style.opacity = 0;
    return;
  }
  const values = visiblePointsForYear(year);
  tooltip.innerHTML = `
    <strong>${year}</strong>
    ${values.map((point) => `
      <span class="tooltip-row">
        <i style="background:${point.color}"></i>
        <span>${point.name}</span>
        <b>${formatBillions(point.value)}</b>
      </span>
    `).join("")}
  `;
  tooltip.style.left = `${event.clientX}px`;
  tooltip.style.top = `${event.clientY}px`;
  tooltip.style.opacity = 1;
}

async function init() {
  const response = await fetch(DATA_URL);
  const text = await response.text();
  state.rows = parseCsv(text);
  state.series = groupSeries(state.rows);
  state.pivotRows = pivotRows(state.rows);
  renderControls();
  renderTable(state.pivotRows);
  startChartAnimation();
}

canvas.addEventListener("mousemove", (event) => {
  if (state.animationProgress < 0.98) return;
  const year = yearFromPointer(event);
  state.hover = year ? { year } : null;
  drawChart(1);
  showTooltip(year, event);
});
canvas.addEventListener("mouseleave", () => {
  state.hover = null;
  drawChart(1);
  showTooltip(null);
});
filterInput.addEventListener("input", filterTable);
window.addEventListener("resize", () => drawChart(1));

init().catch((error) => {
  document.querySelector(".chart-panel").innerHTML = `<p>Unable to load chart data: ${error.message}</p>`;
});
