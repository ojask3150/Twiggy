import normalOrder from "../fixtures/trace-normal-order.json";
import allergenBlock from "../fixtures/trace-allergen-block.json";
import missingCuisine from "../fixtures/trace-missing-cuisine.json";
import type { TraceFixture } from "./graph";

export const REPLAY_FIXTURES: TraceFixture[] = [
  normalOrder as unknown as TraceFixture,
  allergenBlock as unknown as TraceFixture,
  missingCuisine as unknown as TraceFixture,
];
