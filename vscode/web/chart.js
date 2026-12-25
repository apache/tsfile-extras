/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * License); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

'use strict';

const timeScales = { s: 1n, ms: 1000n, us: 1000000n, ns: 1000000000n };

// The reader does not report a time unit. Only guess for plausible Unix dates.
function inferTimeUnit(rows) {
  for (const row of rows) {
    const n = BigInt(row.values[0]);
    const magnitude = n < 0n ? -n : n;
    for (const [unit, scale] of Object.entries(timeScales)) {
      const seconds = magnitude / scale;
      if (seconds >= 100000000n && seconds < 10000000000n) return unit;
    }
  }
}

function timeText(value, { unit, source }) {
  if (unit === 'raw') return String(value);
  const scale = timeScales[source];
  const n = BigInt(value),
    frac = ((n % scale) + scale) % scale;
  const date = new Date(Number((n - frac) / scale) * 1000);
  if (Number.isNaN(+date)) return String(value);
  const iso = date.toISOString().split('.')[0].replace('T', ' ');
  if (unit === 's') return iso;
  const display = timeScales[unit];
  return iso + '.' + String((frac * display) / scale).padStart(String(display).length - 1, '0');
}

function createPlot(onPoint) {
  const host = document.getElementById('plot');
  const noChart = document.getElementById('noChart');
  const note = document.getElementById('chartNote');
  let chart, last, lastTime;
  const style = (key) => getComputedStyle(document.body).getPropertyValue(key).trim();
  function show(payload, time) {
    last = payload;
    lastTime = time;
    const { unit, source } = time;
    const { series, omitted, sampled } = payload;
    const coverage = omitted ? t('seriesCoverage', series.length, series.length + omitted) : '';
    note.textContent = [sampled ? t('sampled') : '', coverage].filter(Boolean).join(' · ');
    note.title = omitted ? t('omitted', series.length, omitted) : '';
    noChart.hidden = series.length > 0;
    if (!series.length) {
      chart?.clear();
      return;
    }
    if (!chart) {
      chart = echarts.init(host, null, { renderer: 'svg', locale: language === 'zh-CN' ? 'ZH' : 'EN' });
      chart.on('click', (p) => {
        if (p.data?.point) onPoint(p.data.point, p.seriesName);
      });
    }
    const fg = getComputedStyle(document.body).color;
    const border = style('--vscode-panel-border') || '#8e9ca746';
    const bg = style('--vscode-editor-background') || getComputedStyle(document.body).backgroundColor;
    const palette = ['#3994ef', '#16af92', '#e5963e', '#aa83ee', '#e16b73', '#60b8cb', '#d15aaa', '#779d35'];
    // Only differences from the origin are converted to floating point.
    const origin = series.reduce(
      (min, s) => (min < BigInt(s.data[0].t) ? min : BigInt(s.data[0].t)),
      BigInt(series[0].data[0].t)
    );
    const fmt = (x) => timeText(origin + BigInt(Math.round(x)), time);
    const day = fmt(0).split(' ')[0];
    const multiDay =
      unit !== 'raw' && series.some((s) => timeText(s.data.at(-1).t, time).split(' ')[0] !== day);
    const compact = (x) => {
      const label = fmt(x);
      if (unit === 'raw') return label;
      return (multiDay ? label.replace(' ', '\n') : label.split(' ').at(-1)).replace(/\.0+$/, '');
    };
    // Avoid thousands of extra SVG nodes on dense plots. Keep markers for
    // short series and isolated values that cannot be drawn as line segments.
    const dense = series.reduce((n, s) => n + s.data.length, 0) > 10000;
    const isolated = (p, i, points) => p.v != null && points[i - 1]?.v == null && points[i + 1]?.v == null;
    const data = series.map((s, i) => ({
      type: 'line',
      name: s.name,
      id: 's' + i,
      showSymbol: !dense || s.data.length <= 220 || s.data.some(isolated),
      showAllSymbol: true,
      symbol: i % 2 ? 'rect' : 'circle',
      symbolSize: s.data.length > 220 ? 3 : 6,
      connectNulls: false,
      clip: true,
      lineStyle: { width: 1.7 },
      emphasis: { focus: 'series' },
      data: s.data.map((p) => ({
        value: [Number(BigInt(p.t) - origin), p.v == null ? null : Number(p.v)],
        point: p,
      })),
    }));
    chart.setOption(
      {
        animation: false,
        backgroundColor: bg,
        textStyle: { color: fg, fontSize: 11 },
        color: palette,
        grid: {
          left: unit === 'raw' ? 51 : 38,
          right: unit === 'raw' ? 65 : 53,
          top: 39,
          bottom: 40,
          containLabel: true,
        },
        legend: {
          type: 'scroll',
          top: 1,
          left: 9,
          right: 12,
          itemGap: 18,
          textStyle: { color: fg, fontSize: 11 },
          pageTextStyle: { color: fg },
          pageIconColor: fg,
        },
        tooltip: {
          trigger: 'axis',
          renderMode: 'richText',
          confine: true,
          backgroundColor: bg,
          borderColor: border,
          textStyle: { color: fg, fontSize: 12 },
          formatter: (items) =>
            items
              .slice(0, 15)
              .map((it, i) => {
                const p = it.data.point;
                return (!i ? timeText(p.t, time) + '\n' : '') + it.seriesName + '   ' + (p.v ?? 'NULL');
              })
              .join('\n'),
        },
        xAxis: {
          type: 'value',
          scale: true,
          min: 'dataMin',
          max: 'dataMax',
          minInterval: unit === 'raw' ? 1 : Math.max(1, Number(timeScales[source] / timeScales[unit])),
          axisLabel: {
            formatter: compact,
            hideOverlap: true,
            color: fg,
            fontSize: 10,
            showMinLabel: true,
            showMaxLabel: true,
          },
          axisLine: { lineStyle: { color: border } },
          splitLine: { show: false },
          axisPointer: { label: { formatter: (p) => fmt(p.value) } },
        },
        yAxis: {
          type: 'value',
          scale: true,
          splitNumber: 4,
          axisLabel: { color: fg, fontSize: 10 },
          splitLine: { lineStyle: { color: border } },
        },
        dataZoom: [
          { type: 'inside', filterMode: 'none' },
          {
            type: 'slider',
            filterMode: 'none',
            bottom: 6,
            height: 17,
            left: 42,
            right: 22,
            borderColor: border,
            showDetail: false,
            brushSelect: false,
            fillerColor: '#3994ef24',
          },
        ],
        series: data,
      },
      { notMerge: true }
    );
    chart.resize();
  }

  new ResizeObserver(() => chart?.resize()).observe(host);
  new MutationObserver(() => {
    if (last && host.clientWidth) show(last, lastTime);
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  async function image(ext) {
    if (!chart || !last?.series.length || !host.clientWidth) throw Error(t('expandChart'));
    const svg = chart.renderToSVGString();
    if (ext === 'svg') return svg;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = host.clientWidth * 2;
      canvas.height = host.clientHeight * 2;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return { show, image, resize: () => chart?.resize() };
}
