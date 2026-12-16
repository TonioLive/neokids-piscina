// Hora local de la piscina (Europe/Madrid), independiente de la zona del servidor de GitHub.
const FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function madrid(ts) {
  const p = Object.fromEntries(FMT.formatToParts(new Date(ts * 1000)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

export const sameMadridDay = (a, b) => !!a && !!b && madrid(a).date === madrid(b).date;
