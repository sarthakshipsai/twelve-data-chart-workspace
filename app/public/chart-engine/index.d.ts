/** Candle opening time in UTC seconds. Custom fields may contain scalar study values. */
export interface Candle {
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly complete?: boolean;
  readonly [field: string]: string | number | boolean | null | undefined;
}

export interface Tick {
  /** UTC seconds. Fractional seconds are allowed. */
  time: number;
  price: number;
  id?: string | number;
  sequence?: number;
}

export type TimeMode = "ordinal" | "elapsed";
export type ChartStyle =
  | "candles"
  | "hollow"
  | "heikin"
  | "bars"
  | "hlc"
  | "line"
  | "area";

export interface SeriesOptions {
  key?: string;
  intervalSeconds?: number;
  timeMode?: TimeMode;
  /**
   * Returns the candle's opening UTC second, or null to skip the tick.
   * Pass null as the option to restore fixed-duration UTC bucketing.
   */
  bucketStart?: ((time: number, intervalSeconds: number) => number | null) | null;
  preserveViewport?: boolean;
}

export interface CoreOptions extends Omit<SeriesOptions, "preserveViewport"> {
  maxBars?: number;
  maxTickIds?: number;
  visibleBars?: number;
  minVisibleBars?: number;
}

export interface ViewRange {
  from?: number;
  to?: number;
  bars?: number;
  follow?: boolean;
}

export interface Viewport {
  readonly key?: string;
  readonly intervalSeconds: number;
  readonly timeMode: TimeMode;
  readonly limit: number;
  readonly follow: boolean;
  readonly total: number;
  readonly from: number | null;
  readonly to: number | null;
  readonly bars: number;
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface ChartGeometry {
  left?: number;
  top?: number;
  width: number;
  height: number;
  priceValues?: Iterable<number>;
  padding?: number;
}

export interface PriceRange {
  readonly low: number;
  readonly high: number;
}

export interface ChartFrame {
  readonly bars: readonly Candle[];
  readonly from: number | null;
  readonly to: number | null;
  readonly domain: PriceRange;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly step: number;
  readonly timeMode: TimeMode;
  readonly intervalSeconds: number;
  xAt(index: number): number | null;
  /** Returns -1 outside the plot or inside a gap in elapsed time mode. */
  indexAt(x: number): number;
  xForTime(time: number): number | null;
  timeAt(x: number): number | null;
  /** Absolute UTC clock time under x in elapsed mode, including inside gaps. */
  elapsedTimeAt(x: number): number | null;
  yForPrice(price: number): number;
  priceAt(y: number): number;
}

export interface InspectResult {
  readonly bar: Candle;
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly price: number;
  readonly pinned: boolean;
}

export interface ChartColors {
  background: string;
  grid: string;
  axis: string;
  text: string;
  up: string;
  down: string;
  accent: string;
  accentText: string;
  crosshair: string;
}

export interface RenderOptions {
  style?: ChartStyle;
  font?: string;
  theme?: Partial<ChartColors>;
  label?: string;
  emptyText?: string;
  axisWidth?: number;
  insetTop?: number;
  insetBottom?: number;
  pricePadding?: number;
  showLastPrice?: boolean;
  showReadout?: boolean;
  formatPrice?: (number: number) => string;
  formatTime?: (time: number, frame: ChartFrame) => string;
  formatInspectTime?: (time: number) => string;
  getPriceValues?: (bars: readonly Candle[]) => Iterable<number>;
  getDisplayBars?: (bars: readonly Candle[]) => readonly Candle[] | undefined;
  onViewport?: (viewport: Viewport) => void;
  onInspect?: (hit: InspectResult | null) => void;
  /** Return false to handle the selected candle externally. */
  onSelect?: (hit: InspectResult) => boolean | void;
  onRender?: (frame: ChartFrame | null) => void;
  beforeSeries?: (context: CanvasRenderingContext2D, frame: ChartFrame) => void;
  afterSeries?: (context: CanvasRenderingContext2D, frame: ChartFrame) => void;
}

export interface ChartOptions extends CoreOptions, RenderOptions {}

export interface UpdateOptions {
  /** Monotonic within a stream generation. */
  revision?: number;
  /** UTC seconds covered through and including this tick time. */
  confirmedThrough?: number;
}

export interface HistoryOptions extends UpdateOptions {
  resetRevision?: boolean;
}

interface MutableChartSeries {
  setSeries(options?: SeriesOptions): boolean;
  setHistory(rows: Iterable<Candle>, options?: HistoryOptions): boolean;
  updateBars(rows: Iterable<Candle>, options?: UpdateOptions): boolean;
  pushTick(tick: Tick): boolean;
  setViewport(range: ViewRange): boolean;
  /** Set finite ascending bounds, or pass null to fit visible prices. */
  setPriceRange(range: PriceRange | null): boolean;
  /** Returns the explicit price range, or null when the scale fits visible prices. */
  getPriceRange(): PriceRange | null;
  getBars(): Candle[];
  getVisibleBars(): Candle[];
  pan(bars: number): boolean;
  zoom(factor: number, anchorFraction?: number): boolean;
  latest(): boolean;
}

export interface ChartCore extends MutableChartSeries {
  /** Translates a clock anchor between two horizontal fractions. */
  panBetween(
    fromFraction: number,
    toFraction: number,
    anchorTime?: number,
  ): boolean;
  zoom(factor: number, anchorFraction?: number, anchorTime?: number): boolean;
  getViewport(): Viewport;
  getFrame(layout: ChartGeometry): ChartFrame;
}

export interface Chart extends MutableChartSeries {
  getViewport(): Viewport | null;
  getFrame(): ChartFrame | null;
  setOptions(options: RenderOptions): void;
  /** Omit dimensions to restore automatic sizing. */
  resize(width?: number, height?: number, pixelRatio?: number): void;
  clearSelection(): boolean;
  invalidate(): void;
  destroy(): void;
}

export function createChartCore(options?: CoreOptions): ChartCore;
export function createChart(host: HTMLElement, options?: ChartOptions): Chart;
