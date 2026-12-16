/**
 * The Graph and Marketing API version for Instagram, Facebook and Meta Ads. Meta removes a version about two
 * years after release (ads versions within a year), so check
 * https://developers.facebook.com/docs/graph-api/changelog/versions and raise it in time. META_GRAPH_VERSION
 * allows a change without a release.
 */
export const META_VERSION = process.env.META_GRAPH_VERSION?.trim() || 'v26.0';
