export const TRAFFIC_SOURCES=['recommended','search','top','related'] as const;
export type TrafficSource=typeof TRAFFIC_SOURCES[number];
export type TrafficEvent={id:string;videoId:string;source:TrafficSource;kind:'impression'|'click';exposure?:string};
export const TRAFFIC_BATCH_SIZE=16;
export const TRAFFIC_QUEUE_SIZE=64;
export const ATTRIBUTION_HOURS=24;
