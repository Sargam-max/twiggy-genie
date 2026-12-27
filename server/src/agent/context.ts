/** Time-of-day and weather hints (bonus). Weather comes from Open-Meteo; failures are silently ignored. */
const cache = new Map<string, { at: number; value: { temp: number; rain: number } | null }>();

async function weather(lat: number, lng: number) {
  const key = `${lat.toFixed(1)},${lng.toFixed(1)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit.value;
  let value = null;
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`,
      { signal: AbortSignal.timeout(2500) });
    const body: any = await res.json();
    if (res.ok) value = { temp: body.current.temperature_2m, rain: body.current.precipitation };
  } catch { /* weather is optional */ }
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function suggestions(lat: number, lng: number, now = new Date()) {
  const hour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  const meal = hour < 5 ? 'late-night snack' : hour < 11 ? 'breakfast' : hour < 16 ? 'lunch' : hour < 19 ? 'evening snack' : 'dinner';
  const w = await weather(lat, lng);
  const mood = !w ? null : w.rain > 0 ? "It's raining: something hot would be nice." : w.temp >= 32 ? "It's hot: something light or sweet would be nice."
    : w.temp <= 18 ? "It's chilly: something warm would be nice." : null;
  const chips = [`Suggest a ${meal} under ₹300`, 'Order my usual', 'Kuch spicy chahiye, 30 minute mein'];
  if (mood) chips.unshift(w!.rain > 0 ? 'Something hot for this rain' : w!.temp >= 32 ? 'Something light for this heat' : 'Something warm');
  return { meal, weather: w, note: mood ?? `Good time for ${meal}.`, chips };
}
