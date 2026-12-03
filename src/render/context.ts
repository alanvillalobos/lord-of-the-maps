import type { Detail } from '../detail';
import type { MapData } from '../model';
import type { Classified } from '../osm';
import type { MapProjection } from '../projection';
import type { Mask, SpacingIndex } from './mask';
import type { Random } from './random';

export type RenderContext = {
  data: MapData;
  proj: MapProjection;
  /** OSM layers already filtered to the requested detail. */
  osm: Classified;
  detail: Detail;
  /** Winter: every tree but the conifers is bare. */
  winter: boolean;
  random: Random;
  defs: SVGDefsElement;
  /** Document-unique id, so an old preview and a new render never share clip or pattern ids. */
  id(name: string): string;
  /** Water, settlements, labels and relief symbols: places new symbols must avoid. */
  blocked: Mask;
  /** Water only: lakes, sea, rivers and canals. */
  water: Mask;
  /** Minimum-spacing index shared by mountains and hills. */
  relief: SpacingIndex;
  measure(text: string, size: number, italic?: boolean, letterSpacing?: number): number;
};
