import type { API, Characteristic, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig, Service } from 'homebridge';

import { SunPositionAccessory } from './platformAccessory';
import { ForecastAccessory } from './forecastAccessory';
import { Tempest } from './tempest';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings';

// This is only required when using Custom Services and Characteristics not support by HomeKit
import { EveHomeKitTypes } from 'homebridge-lib/EveHomeKitTypes';

export interface SunPositionConfig extends PlatformConfig {
  location: {
    lat: number;
    long: number;
  };
  tempestKey?: string;
  tempestStationID?: string;
  updatePeriod?: number;
  debug?: boolean;
}

const FORECAST_LABELS = ['Today', 'Tomorrow', 'In 2 Days'];
const FORECAST_REFRESH_INTERVAL = 60 * 60 * 1000; // 1 hour

export class SunPositionPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  public readonly accessories: Map<string, PlatformAccessory> = new Map();
  public readonly discoveredCacheUUIDs: string[] = [];
  private readonly accessoryHandlers: SunPositionAccessory[] = [];
  private readonly forecastHandlers: ForecastAccessory[] = [];
  private forecastRefreshTimer?: NodeJS.Timeout;
  private forecastShuttingDown = false;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public readonly CustomServices: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public readonly CustomCharacteristics: any;

  constructor(
    public readonly log: Logging,
    public readonly config: SunPositionConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    this.CustomServices = new EveHomeKitTypes(this.api).Services;
    this.CustomCharacteristics = new EveHomeKitTypes(this.api).Characteristics;

    this.log.debug('Finished initializing platform:', this.config.name);

    this.api.on('didFinishLaunching', () => {
      log.debug('Executed didFinishLaunching callback');
      this.discoverDevices();
    });

    this.api.on('shutdown', () => {
      log.debug('Homebridge shutting down, cleaning up accessories');
      this.forecastShuttingDown = true;
      if (this.forecastRefreshTimer) {
        clearInterval(this.forecastRefreshTimer);
      }
      for (const handler of this.accessoryHandlers) {
        handler.destroy();
      }
    });
  }

  debugLog(message: string, ...args: unknown[]) {
    if (this.config.debug) {
      this.log.info('[DEBUG] ' + message, ...args);
    } else {
      this.log.debug(message, ...args);
    }
  }

  configureAccessory(accessory: PlatformAccessory) {
    this.log.info('Loading accessory from cache:', accessory.displayName);
    this.accessories.set(accessory.UUID, accessory);
  }

  discoverDevices() {
    if (!this.config.location ||
        !Number.isFinite(this.config.location.lat) ||
        !Number.isFinite(this.config.location.long)) {
      this.log.error('Missing or invalid location configuration');
      return;
    }

    const sunDevice = {
      uniqueId: 'sun-position',
      displayName: this.config.name || 'Sun',
      location: this.config.location,
      tempestKey: this.config.tempestKey,
      tempestStationID: this.config.tempestStationID,
      updatePeriod: this.config.updatePeriod || 5,
    };

    // Register main sun/weather accessory
    const uuid = this.api.hap.uuid.generate(sunDevice.uniqueId);
    const existingAccessory = this.accessories.get(uuid);

    if (existingAccessory) {
      this.log.info('Restoring existing accessory from cache:', existingAccessory.displayName);
      existingAccessory.context.device = sunDevice;
      this.api.updatePlatformAccessories([existingAccessory]);
      this.accessoryHandlers.push(new SunPositionAccessory(this, existingAccessory));
    } else {
      this.log.info('Adding new accessory:', sunDevice.displayName);
      const accessory = new this.api.platformAccessory(sunDevice.displayName, uuid);
      accessory.context.device = sunDevice;
      this.accessoryHandlers.push(new SunPositionAccessory(this, accessory));
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    }
    this.discoveredCacheUUIDs.push(uuid);

    // Register forecast accessories (only if Tempest is configured)
    if (this.config.tempestKey && this.config.tempestStationID) {
      this.discoverForecastAccessories();
      this.startForecastRefresh();
    }

    // Remove stale cached accessories
    for (const [uuid, accessory] of this.accessories) {
      if (!this.discoveredCacheUUIDs.includes(uuid)) {
        this.log.info('Removing existing accessory from cache:', accessory.displayName);
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }
  }

  private discoverForecastAccessories() {
    for (let i = 0; i < FORECAST_LABELS.length; i++) {
      const label = FORECAST_LABELS[i];
      const forecastId = `forecast-day-${i}`;
      const uuid = this.api.hap.uuid.generate(forecastId);

      let accessory: PlatformAccessory;
      const existing = this.accessories.get(uuid);

      if (existing) {
        this.log.info('Restoring forecast accessory from cache:', label);
        existing.context.forecastId = forecastId;
        existing.context.forecastIndex = i;
        this.api.updatePlatformAccessories([existing]);
        accessory = existing;
      } else {
        this.log.info('Adding forecast accessory:', label);
        accessory = new this.api.platformAccessory(label, uuid);
        accessory.context.forecastId = forecastId;
        accessory.context.forecastIndex = i;
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }

      this.forecastHandlers.push(new ForecastAccessory(this, accessory));
      this.discoveredCacheUUIDs.push(uuid);
    }
  }

  private startForecastRefresh() {
    const stationId = this.config.tempestStationID!;
    const tempest = new Tempest(this.config.tempestKey!);

    const refresh = async () => {
      try {
        const days = await tempest.getForecast(stationId);
        if (this.forecastShuttingDown) return;
        this.log.info(`Forecast refreshed: ${days.length} days available`);
        for (let i = 0; i < this.forecastHandlers.length; i++) {
          if (days[i]) {
            this.forecastHandlers[i].update(days[i]);
          } else {
            this.log.warn(`No forecast data for ${FORECAST_LABELS[i]}, keeping previous values`);
          }
        }
      } catch (err) {
        this.log.warn('Failed to refresh forecast:', err instanceof Error ? err.message : 'Unknown error');
      }
    };

    // Fetch immediately on startup
    refresh();

    // Then refresh once per hour
    this.forecastRefreshTimer = setInterval(refresh, FORECAST_REFRESH_INTERVAL);
  }
}
