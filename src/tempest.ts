import axios from 'axios';
import WebSocket from 'ws';
import { EventEmitter } from 'events';
import { Logging } from 'homebridge';

const BASE_URL = 'https://swd.weatherflow.com/swd/rest';
const STATION_OBSERVATION_URL = (stationId: string) => `${BASE_URL}/observations/station/${stationId}`;
const STATION_METADATA_URL = (stationId: string) => `${BASE_URL}/stations/${stationId}`;
const FORECAST_URL = (stationId: string) => `${BASE_URL}/better_forecast?station_id=${stationId}`;
const WEBSOCKET_URL = 'wss://ws.weatherflow.com/swd/data';

interface TempestObservationData {
  obs: Array<{
    air_temperature: number;
    brightness: number;
    relative_humidity: number;
    barometric_pressure: number;
    wind_avg: number;
    wind_direction: number;
    solar_radiation: number;
    uv: number;
    timestamp: number;
    [key: string]: unknown; // For other fields we might not use
  }>;
  station_units: {
    units_temp: string;
    units_other: string;
    [key: string]: string;
  };
}

interface WebSocketMessage {
  type: string;
  device_id?: number;
  serial_number?: string;
  hub_sn?: string;
  obs?: number[][];
  evt?: number[];
  id?: string;
}

interface WebSocketObservation {
  type: 'obs_st';
  device_id: number;
  obs: number[][];
}

// Listen start/stop message types
interface ListenStartMessage {
  type: 'listen_start';
  device_id: number;
  id: string;
}

interface ListenStopMessage {
  type: 'listen_stop';
  device_id: number;
  id: string;
}

interface TempestForecastResponse {
  forecast: {
    daily: Array<{
      day_start_local: number;
      conditions: string;
      icon: string;
      sunrise: number;
      sunset: number;
      air_temp_high: number;
      air_temp_low: number;
      day_precip_probability: number;
      precip_type: string;
      precip_accumulation_sum: number;
    }>;
  };
}

export interface ForecastDay {
  dayStartLocal: number;   // unix timestamp, local midnight
  conditions: string;
  tempHigh: number;        // °C
  tempLow: number;         // °C
  rainChance: number;      // 0-100
  rainAccumulation: number; // mm
  precipType: string;
  sunrise: number;
  sunset: number;
}

interface StationMetadata {
  stations: Array<{
    station_id: number;
    name: string;
    devices: Array<{
      device_id: number;
      device_type: string;
      device_meta: {
        agl: number;
        name: string;
      };
    }>;
  }>;
}

export class Observations {
  private tempestData?: TempestObservationData;
  private observation?: TempestObservationData['obs'][0];
  private wsObservation?: WebSocketObservation;

  constructor(data: TempestObservationData | WebSocketObservation) {
    if ('obs' in data && Array.isArray(data.obs) && data.obs.length > 0) {
      // Check if this is HTTP API data (obs[0] is an object) or WebSocket data (obs[0] is an array)
      if (typeof data.obs[0] === 'object' && !Array.isArray(data.obs[0])) {
        // HTTP API data
        this.tempestData = data as TempestObservationData;
        this.observation = this.tempestData.obs[0];
      } else {
        // WebSocket data
        this.wsObservation = data as WebSocketObservation;
      }
    }
  }

  get airTemperature(): number {
    let temp: number;

    if (this.observation) {
      // HTTP API data
      temp = this.observation.air_temperature;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - air temperature is at index 7 in the first obs array
      temp = this.wsObservation.obs[0][7];
    } else {
      return 20; // Default temperature
    }

    return Math.round(temp * 100) / 100; // Round to 2 decimal places
  }

  get lux(): number {
    if (this.observation) {
      // HTTP API data
      return this.observation.brightness;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - brightness is at index 9 in the first obs array
      return this.wsObservation.obs[0][9];
    }
    return 0.0001; // Default lux value
  }

  get humidity(): number {
    if (this.observation) {
      // HTTP API data
      return this.observation.relative_humidity;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - relative humidity is at index 8
      return this.wsObservation.obs[0][8];
    }
    return 50; // Default humidity
  }

  get pressure(): number {
    if (this.observation) {
      // HTTP API data
      return this.observation.barometric_pressure;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - station pressure is at index 6
      return this.wsObservation.obs[0][6];
    }
    return 1013.25; // Default pressure (sea level)
  }

  get uvIndex(): number {
    if (this.observation) {
      // HTTP API data
      return this.observation.uv || 0;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - UV index is at index 10
      return this.wsObservation.obs[0][10];
    }
    return 0; // Default UV index
  }

  get solarRadiation(): number {
    if (this.observation) {
      // HTTP API data
      return this.observation.solar_radiation || 0;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - solar radiation is at index 11
      return this.wsObservation.obs[0][11];
    }
    return 0; // Default solar radiation
  }

  get windSpeed(): number {
    if (this.observation) {
      // HTTP API data
      return this.observation.wind_avg;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - wind average is at index 2
      return this.wsObservation.obs[0][2];
    }
    return 0; // Default wind speed
  }

  get windDirection(): number {
    if (this.observation) {
      // HTTP API data
      return this.observation.wind_direction;
    } else if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - wind direction is at index 4
      return this.wsObservation.obs[0][4];
    }
    return 0; // Default wind direction
  }

  get windGust(): number {
    if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - wind gust is at index 3
      return this.wsObservation.obs[0][3];
    }
    return this.windSpeed; // Default to wind speed if no gust data
  }

  get rainAccumulated(): number {
    if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - rain accumulated is at index 12
      return this.wsObservation.obs[0][12];
    }
    return 0; // Default rain accumulation
  }

  get precipitationType(): number {
    if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - precipitation type is at index 13 (0=none, 1=rain, 2=hail)
      return this.wsObservation.obs[0][13];
    }
    return 0; // Default no precipitation
  }

  get lightningDistance(): number {
    if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - lightning strike avg distance is at index 14
      return this.wsObservation.obs[0][14];
    }
    return 0; // Default no lightning
  }

  get lightningCount(): number {
    if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - lightning strike count is at index 15
      return this.wsObservation.obs[0][15];
    }
    return 0; // Default no lightning
  }

  get batteryVoltage(): number {
    if (this.wsObservation && this.wsObservation.obs.length > 0) {
      // WebSocket data - battery voltage is at index 16
      return this.wsObservation.obs[0][16];
    }
    return 3.3; // Default battery voltage
  }

  // True only for WebSocket observations — HTTP API doesn't include battery data
  get hasBatteryData(): boolean {
    return !!(this.wsObservation && this.wsObservation.obs.length > 0);
  }

  // Derived properties
  get isRaining(): boolean {
    return this.precipitationType === 1 || this.rainAccumulated > 0;
  }

  get isHailing(): boolean {
    return this.precipitationType === 2;
  }

  get isLightningDetected(): boolean {
    return this.lightningCount > 0 && this.lightningDistance > 0 && this.lightningDistance <= 50;
  }

  get batteryLevel(): number {
    // Tempest battery voltage ranges based on WeatherFlow documentation
    // Full charge: ~2.75V, Low battery warning: ~2.35V, Critical: ~2.1V
    const minVoltage = 2.1;   // Critical low (0%)
    const maxVoltage = 2.75;  // Full charge (100%)
    const voltage = this.batteryVoltage;

    // Use a more realistic curve for lithium battery discharge
    const percentage = ((voltage - minVoltage) / (maxVoltage - minVoltage)) * 100;
    return Math.round(Math.max(0, Math.min(100, percentage)));
  }

  get isLowBattery(): boolean {
    // Low battery warning when voltage drops below 2.35V (~38% based on our curve)
    return this.batteryVoltage < 2.35;
  }
}

export class Tempest extends EventEmitter {
  private token: string;
  private ws?: WebSocket;
  private isConnecting = false;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectInterval = 30000; // 30 seconds initial interval
  private maxReconnectInterval = 300000; // 5 minutes max
  private consecutiveFailures = 0;
  private maxRetries = 10;
  private deviceId?: number;
  private forecastCache?: { days: ForecastDay[]; fetchedAt: number };
  private reconnectStopped = false;

  constructor(token: string) {
    super();
    this.token = token;
  }

  async getStationObservation(stationId: string): Promise<Observations> {
    const response = await this.makeRequest(STATION_OBSERVATION_URL(stationId));
    return new Observations(response);
  }

  async getForecast(stationId: string, forceRefresh = false): Promise<ForecastDay[]> {
    const ONE_HOUR = 60 * 60 * 1000;
    if (!forceRefresh && this.forecastCache && (Date.now() - this.forecastCache.fetchedAt) < ONE_HOUR) {
      return this.forecastCache.days;
    }

    const { data } = await axios.get<TempestForecastResponse>(FORECAST_URL(stationId), {
      params: { token: this.token },
      timeout: 30000,
    });

    const days: ForecastDay[] = data.forecast.daily.map(d => ({
      dayStartLocal: d.day_start_local,
      conditions: d.conditions ?? '',
      tempHigh: d.air_temp_high,
      tempLow: d.air_temp_low,
      rainChance: d.day_precip_probability ?? 0,
      rainAccumulation: d.precip_accumulation_sum ?? 0,
      precipType: d.precip_type ?? 'none',
      sunrise: d.sunrise,
      sunset: d.sunset,
    }));

    this.forecastCache = { days, fetchedAt: Date.now() };
    return days;
  }

  async getStationMetadata(stationId: string): Promise<StationMetadata> {
    const { data } = await axios.get<StationMetadata>(STATION_METADATA_URL(stationId), {
      params: {
        token: this.token,
      },
    });
    return data;
  }

  async getTempestDeviceId(stationId: string): Promise<number | null> {
    try {
      const metadata = await this.getStationMetadata(stationId);

      // Look for the Tempest device (device_type: "ST")
      for (const station of metadata.stations) {
        for (const device of station.devices) {
          if (device.device_type === 'ST') {
            return device.device_id;
          }
        }
      }

      return null;
    } catch (error) {
      return null;
    }
  }

  async connectWebSocket(stationId: string, logger: Logging): Promise<void> {
    if (this.isConnecting || this.isConnected()) {
      logger.debug('WebSocket connection already in progress or connected');
      return;
    }

    // Get device ID first if we don't have it
    if (!this.deviceId) {
      const deviceId = await this.getTempestDeviceId(stationId);
      if (!deviceId) {
        throw new Error('Could not get device ID for station');
      }
      this.deviceId = deviceId;
    }

    this.isConnecting = true;

    // Use API key authentication (more stable than token)
    const wsUrl = `${WEBSOCKET_URL}?token=${this.token}`;
    logger.info(`Connecting to Tempest WebSocket for device ${this.deviceId}...`);

    this.ws = new WebSocket(wsUrl);

    this.ws.on('open', () => {
      this.isConnecting = false;
      this.consecutiveFailures = 0;
      this.reconnectInterval = 30000; // Reset interval
      this.reconnectStopped = false;
      logger.info('Connected to Tempest WebSocket');
      this.emit('connected');

      // Start listening for observations from our specific device
      this.startListening();
    });

    this.ws.on('message', (data) => {
      this.handleWebSocketMessage(data, logger);
    });

    this.ws.on('error', (error) => {
      this.isConnecting = false;
      logger.error(`WebSocket error: ${error.message}`);

      // Send stop listening message if we were connected
      this.sendStopListening();

      this.emit('error', error);
      // Do not call scheduleReconnect here — the 'close' event always fires after 'error'
      // and will handle reconnection, preventing double-scheduling.
    });

    this.ws.on('close', (code, reason) => {
      this.isConnecting = false;
      logger.warn(`WebSocket closed (code: ${code}, reason: ${reason || 'none'})`);

      // Send stop listening message if we were connected
      this.sendStopListening();

      this.emit('disconnected');
      this.scheduleReconnect(stationId, logger);
    });
  }

  private startListening(): void {
    if (!this.ws || !this.deviceId) return;

    const listenMessage: ListenStartMessage = {
      type: 'listen_start',
      device_id: this.deviceId,
      id: Date.now().toString(),
    };

    this.ws.send(JSON.stringify(listenMessage));
  }

  private sendStopListening(): void {
    if (!this.ws || !this.deviceId || this.ws.readyState !== WebSocket.OPEN) return;

    const stopMessage: ListenStopMessage = {
      type: 'listen_stop',
      device_id: this.deviceId,
      id: Date.now().toString(),
    };

    try {
      this.ws.send(JSON.stringify(stopMessage));
    } catch (error) {
      // Ignore errors when sending stop message during disconnection
    }
  }

  private handleWebSocketMessage(data: WebSocket.Data, logger: Logging): void {
    try {
      const message: WebSocketMessage = JSON.parse(data.toString());

      // Handle observation messages
      if (message.type === 'obs_st' && message.obs && message.device_id === this.deviceId && message.device_id !== undefined) {
        const observation: WebSocketObservation = {
          type: 'obs_st',
          device_id: message.device_id,
          obs: message.obs,
        };

        const observations = new Observations(observation);
        this.emit('observation', observations);
      }
      // Handle acknowledgments and other message types silently
      else if (message.type === 'ack') {
        logger.debug(`WebSocket ACK received for message ID: ${message.id || 'unknown'}`);
      }
    } catch (error) {
      logger.error(`Failed to parse WebSocket message: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private scheduleReconnect(stationId: string, logger: Logging): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }

    this.consecutiveFailures++;

    // Stop trying after max retries (> not >= so all maxRetries attempts fire)
    if (this.consecutiveFailures > this.maxRetries) {
      this.reconnectStopped = true;
      logger.error(`Max reconnection attempts (${this.maxRetries}) reached. Stopping reconnection attempts.`);
      return;
    }

    // Exponential backoff with jitter to avoid thundering herd
    const baseDelay = Math.min(this.reconnectInterval * Math.pow(1.5, this.consecutiveFailures), this.maxReconnectInterval);
    const jitter = Math.random() * 0.3 * baseDelay; // 30% jitter
    const delay = baseDelay + jitter;

    logger.info(`Scheduling WebSocket reconnection in ${Math.round(delay / 1000)} seconds (attempt ${this.consecutiveFailures}/${this.maxRetries})`);

    this.reconnectTimer = setTimeout(async () => {
      try {
        await this.connectWebSocket(stationId, logger);
      } catch (error) {
        logger.error(`Reconnection failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }, delay);
  }

  async forceReconnect(stationId: string, logger: Logging): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    if (this.ws) {
      const ws = this.ws;
      this.ws = undefined;
      this.isConnecting = false;
      ws.removeAllListeners();
      // Wait for close handshake before opening a new connection to avoid briefly
      // holding two simultaneous connections against the WeatherFlow rate limit.
      await new Promise<void>((resolve) => {
        ws.once('close', resolve);
        ws.close(1000, 'Reconnecting stale connection');
        setTimeout(() => { try { ws.terminate(); } catch (_) { /* ignore */ } resolve(); }, 2000);
      });
    }

    // Allow reconnect attempts after maxRetries; don't reset backoff counters so
    // the exponential backoff state is preserved if the server keeps rejecting.
    this.reconnectStopped = false;

    try {
      await this.connectWebSocket(stationId, logger);
    } catch (error) {
      logger.error(`Force reconnect failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  async reconnectIfNeeded(stationId: string, logger: Logging): Promise<boolean> {
    if (this.isConnected()) {
      return true;
    }

    if (this.isConnecting) {
      logger.debug('WebSocket connection already in progress');
      return false;
    }

    // If a reconnect is already scheduled via backoff, don't bypass it
    if (this.reconnectTimer) {
      logger.debug('WebSocket reconnect already scheduled, skipping manual reconnect');
      return false;
    }

    // Respect the maxRetries stopper — forceReconnect bypasses this for zombie detection
    if (this.reconnectStopped || this.consecutiveFailures >= this.maxRetries) {
      logger.debug('Max reconnection attempts reached, skipping manual reconnect');
      return false;
    }

    try {
      await this.connectWebSocket(stationId, logger);
      return true;
    } catch (error) {
      logger.error(`Manual reconnection failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return false;
    }
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    if (this.ws) {
      // Send stop listening message if connected
      this.sendStopListening();

      const ws = this.ws;
      this.ws = undefined;

      // Close with code 1000 (normal closure) so the server counts this connection as cleanly closed.
      // Force-terminate after 2 seconds if the close handshake doesn't complete, preventing ghost
      // connections that count against the rate limit on next startup.
      ws.close(1000, 'Plugin shutting down');
      const terminateTimer = setTimeout(() => ws.terminate(), 2000);
      ws.once('close', () => clearTimeout(terminateTimer));
    }
  }

  private async makeRequest(url: string): Promise<TempestObservationData> {
    const { data } = await axios.get<TempestObservationData>(url, {
      params: {
        token: this.token,
      },
    });
    return data;
  }
}