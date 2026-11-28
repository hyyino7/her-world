declare const names: readonly ["recall", "retire", "slim", "lifeTools", "series"];
type Switch = typeof names[number];
export type MeasureSwitches = Pick<ReadonlySet<Switch>, 'has' | typeof Symbol.iterator>;
export declare function measureSwitches(env?: NodeJS.ProcessEnv, warn?: {
    (...data: any[]): void;
    (message?: any, ...optionalParams: any[]): void;
}): MeasureSwitches;
export {};
