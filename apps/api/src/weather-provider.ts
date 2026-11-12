// The weather port of UC-257. The provider is configurable (spec: "Weather API, provider configurable"); the default is Open-Meteo, a public forecast service that needs no key. Only latitude and
// longitude are sent to it (never a name, a branch id or anything about the franchise), and the answer is stored as received after the unreadable hours are dropped.
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { parseOpenMeteo, saveSnapshot } from '#ai';
import type { WeatherLocation, WeatherProvider } from '#ai';

export interface WeatherConfig {
  provider: 'open-meteo';
  baseUrl: string;
  timeoutMs: number;
}
export const DEFAULT_WEATHER: WeatherConfig = { provider: 'open-meteo', baseUrl: 'https://api.open-meteo.com', timeoutMs: 8000 };

export function openMeteoProvider(cfg: WeatherConfig = DEFAULT_WEATHER, fetchFn: typeof fetch = fetch): WeatherProvider {
  return {
    source: 'open-meteo',
    async fetch(point) {
      if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude))
        throw new DomainError('WEATHER_UNAVAILABLE', 'the location has no usable coordinates');
      const url = new URL('/v1/forecast', cfg.baseUrl);
      url.searchParams.set('latitude', point.latitude.toFixed(4));
      url.searchParams.set('longitude', point.longitude.toFixed(4));
      url.searchParams.set('hourly', 'precipitation,temperature_2m,wind_speed_10m');
      url.searchParams.set('wind_speed_unit', 'kmh');
      url.searchParams.set('timezone', 'UTC');
      url.searchParams.set('forecast_days', '3');
      let r: Response;
      try {
        r = await fetchFn(url, { signal: AbortSignal.timeout(cfg.timeoutMs), headers: { accept: 'application/json' } });
      } catch {
        throw new DomainError('WEATHER_UNAVAILABLE', 'the weather service could not be reached');
      }
      if (!r.ok) throw new DomainError('WEATHER_UNAVAILABLE', `the weather service answered ${r.status}`);
      let body: unknown;
      try {
        body = await r.json();
      } catch {
        throw new DomainError('WEATHER_UNREADABLE', 'the weather service answered in a form that cannot be read');
      }
      return parseOpenMeteo(body);
    },
  };
}

/** Fetches a forecast for the location and stores it as received. A provider failure is a DomainError the caller reports; nothing is stored for it. */
export async function fetchAndStore(tx: Tx, provider: WeatherProvider, loc: WeatherLocation): Promise<{ id: string; hours: number; dropped: number }> {
  const f = await provider.fetch({ latitude: loc.latitude, longitude: loc.longitude });
  const id = await saveSnapshot(tx, loc.id, provider.source, f.hours);
  return { id, hours: f.hours.length, dropped: f.dropped };
}
