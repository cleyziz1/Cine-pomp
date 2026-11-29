import { mkdir, writeFile } from 'node:fs/promises';

const escape = value => String(value ?? '').replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const mean = list => list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;

export function summarize(report) {
  return report.bots.map(bot => {
    const rows = report.samples.flatMap(sample => sample.players.filter(player => player.id === bot.id && player.drift !== null)
      .map(player => ({ ...player, second: sample.second })));
    const values = rows.map(row => Math.abs(row.drift));
    const lastSecond = report.samples.at(-1)?.second ?? 0;
    const normal = rows.filter(row => row.phase === 'steady');
    return {
      ...bot,
      samples: rows.length,
      mean: mean(values),
      max: values.length ? Math.max(...values) : null,
      outsideSeconds: rows.filter(row => Math.abs(row.drift) >= 0.3).length,
      firstMinute: mean(normal.filter(row => row.second < 60).map(row => Math.abs(row.drift))),
      lastMinute: mean(normal.filter(row => row.second >= lastSecond - 59).map(row => Math.abs(row.drift)))
    };
  });
}

const seconds = value => Number.isFinite(value) ? value.toFixed(3) : '—';

export async function writeReport(report) {
  await mkdir(new URL('./reports/', import.meta.url), { recursive: true });
  const name = report.startedAt.replace(/[:.]/g, '-') + '-' + report.room;
  const path = new URL('./reports/' + name, import.meta.url);
  const bots = report.summary;
  const max = Math.max(0.5, ...bots.map(bot => bot.max || 0));
  const duration = Math.max(1, report.samples.at(-1)?.second ?? 1);
  const x = second => 44 + 880 * second / duration;
  const y = drift => 224 - 206 * Math.abs(drift) / max;
  const paths = bots.filter(bot => bot.id !== 1).map(bot => {
    const points = report.samples.flatMap(row => {
      const player = row.players.find(item => item.id === bot.id);
      return player && Number.isFinite(player.drift) ? [x(row.second) + ',' + y(player.drift)] : [];
    });
    const color = 'hsl(' + (bot.id * 57 % 360) + ' 65% 42%)';
    return '<polyline fill="none" stroke="' + color + '" points="' + points.join(' ') + '"/>';
  }).join('');
  const rows = bots.map(b => '<tr>' + [b.name, b.profile, b.samples, seconds(b.mean), seconds(b.max),
    b.outsideSeconds, seconds(b.firstMinute), seconds(b.lastMinute)].map(value => '<td>' + escape(value) + '</td>').join('') + '</tr>').join('');
  const events = report.events.map(e => '<li>' + escape(e.at) + ' · ' + escape(e.message) + '</li>').join('');
  const failures = report.failures.map(e => '<li>' + escape(e.at) + ' · ' + escape(e.message) + '</li>').join('');
  const html = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Laboratório de sincronia</title>' +
    '<style>body{font:16px system-ui;margin:2rem auto;max-width:1050px;padding:0 1rem;color:#172238}table{width:100%;border-collapse:collapse}' +
    'th,td{text-align:left;border-bottom:1px solid #ccd4de;padding:.5rem}li{margin:.35rem 0}svg{width:100%;height:auto}</style>' +
    '<h1>' + (report.failures.length ? 'FALHOU' : 'PASSOU') + '</h1><p>' + escape(report.url) + ' · ' + escape(report.title) +
    ' · ' + escape(report.room) + '</p><h2>Desvio por bot em segundos</h2><table><thead><tr><th>Bot</th><th>Perfil</th><th>Amostras</th>' +
    '<th>Média</th><th>Máximo</th><th>Amostras ≥ 0,3 s</th><th>1º min</th><th>Últ. min</th></tr></thead><tbody>' + rows +
    '</tbody></table><h2>Desvio absoluto ao longo do tempo</h2><svg viewBox="0 0 960 255" role="img" aria-label="Desvio em segundos por bot">' +
    '<text x="5" y="22">' + max.toFixed(2) + '</text><text x="20" y="227">0</text><text x="870" y="247">' + duration.toFixed(0) + ' s</text>' +
    '<path d="M44 18 V224 H925" fill="none" stroke="#445"/><line x1="44" x2="925" y1="' + y(0.3) + '" y2="' + y(0.3) +
    '" stroke="#ba3434" stroke-dasharray="5 4"/>' + paths + '</svg><h2>Linha do tempo</h2><ul>' + events +
    '</ul><h2>Falhas</h2><ul>' + (failures || '<li>Nenhuma.</li>') + '</ul></html>';
  await Promise.all([
    writeFile(new URL(path.href + '.json'), JSON.stringify(report, null, 2)),
    writeFile(new URL(path.href + '.html'), html)
  ]);
  return path.href;
}
