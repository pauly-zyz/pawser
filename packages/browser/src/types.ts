/** Structural subset of @pawser/runtime's RuntimeEndpoints (keeps packages decoupled). */
export interface RuntimeEndpointsLike {
  cdpWsUrl: string;
  token: string;
}
