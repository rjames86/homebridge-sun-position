import type { PlatformAccessory, Service, Characteristic } from 'homebridge';
import type { SunPositionPlatform } from './platform';
import type { ForecastDay } from './tempest';

// Custom UUIDs for forecast-specific characteristics (Eve-compatible where possible)
const TEMP_LOW_UUID = 'e863f10a-079e-48ff-8f27-9c2605a29f52';   // Eve temp low
const CONDITION_UUID = 'cd65a9ab-85ad-494a-b2bd-2f380084134d';  // Eve condition text

export class ForecastAccessory {
  private temperatureService: Service;
  private humidityService: Service;
  private tempLowCharacteristic?: Characteristic;
  private conditionCharacteristic?: Characteristic;

  constructor(
    private readonly platform: SunPositionPlatform,
    private readonly accessory: PlatformAccessory,
  ) {
    this.accessory.getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'github.com rjames86')
      .setCharacteristic(this.platform.Characteristic.Model, 'Tempest Weather Forecast')
      .setCharacteristic(this.platform.Characteristic.SerialNumber, accessory.context.forecastId);

    // TemperatureSensor: CurrentTemperature = daily high (automatable)
    this.temperatureService =
      this.accessory.getService(this.platform.Service.TemperatureSensor) ||
      this.accessory.addService(this.platform.Service.TemperatureSensor, accessory.displayName, 'forecast-temp');
    this.temperatureService.setCharacteristic(this.platform.Characteristic.Name, accessory.displayName);
    this.temperatureService.setCharacteristic(this.platform.Characteristic.CurrentTemperature, 20);

    // HumiditySensor: CurrentRelativeHumidity = rain chance % (automatable)
    this.humidityService =
      this.accessory.getService(this.platform.Service.HumiditySensor) ||
      this.accessory.addService(this.platform.Service.HumiditySensor, 'Rain Chance', 'forecast-rain');
    this.humidityService.setCharacteristic(this.platform.Characteristic.Name, 'Rain Chance');
    this.humidityService.setCharacteristic(this.platform.Characteristic.CurrentRelativeHumidity, 0);

    this.createCustomCharacteristics();
  }

  private createCustomCharacteristics() {
    const { Characteristic, Formats, Perms, Units } = this.platform.api.hap;

    class TempLowCharacteristic extends Characteristic {
      static readonly UUID = TEMP_LOW_UUID;
      constructor() {
        super('Temperature Low', TempLowCharacteristic.UUID, {
          format: Formats.FLOAT,
          unit: Units.CELSIUS,
          minValue: -50,
          maxValue: 100,
          minStep: 0.1,
          perms: [Perms.PAIRED_READ, Perms.NOTIFY],
        });
        this.value = this.getDefaultValue();
      }
    }

    class ConditionCharacteristic extends Characteristic {
      static readonly UUID = CONDITION_UUID;
      constructor() {
        super('Condition', ConditionCharacteristic.UUID, {
          format: Formats.STRING,
          perms: [Perms.PAIRED_READ, Perms.NOTIFY],
        });
        this.value = this.getDefaultValue();
      }
    }

    this.tempLowCharacteristic =
      this.temperatureService.getCharacteristic(TempLowCharacteristic) ||
      this.temperatureService.addCharacteristic(TempLowCharacteristic);

    this.conditionCharacteristic =
      this.temperatureService.getCharacteristic(ConditionCharacteristic) ||
      this.temperatureService.addCharacteristic(ConditionCharacteristic);
  }

  update(forecast: ForecastDay) {
    this.temperatureService.updateCharacteristic(
      this.platform.Characteristic.CurrentTemperature,
      forecast.tempHigh,
    );
    this.humidityService.updateCharacteristic(
      this.platform.Characteristic.CurrentRelativeHumidity,
      Math.round(Math.max(0, Math.min(100, forecast.rainChance))),
    );
    if (this.tempLowCharacteristic) {
      this.tempLowCharacteristic.updateValue(forecast.tempLow);
    }
    if (this.conditionCharacteristic) {
      this.conditionCharacteristic.updateValue(forecast.conditions);
    }

    this.platform.log.info(
      `Forecast update [${this.accessory.displayName}]: ` +
      `High ${forecast.tempHigh}°C / Low ${forecast.tempLow}°C, ` +
      `Rain ${forecast.rainChance}%, ${forecast.conditions}`,
    );
  }
}
