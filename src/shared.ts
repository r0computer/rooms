// Small things the engine, the pages and the rooms program agree on. No side effects.
export const HEADS = ['none', 'beanie', 'beret', 'cap', 'tophat', 'fedora', 'phones', 'bag1', 'bag2', 'bag3'];
export const NECKS = ['none', 'scarf', 'bow', 'tie', 'braces', 'waistcoat'];
export const COLOURS = ['burgundy', 'mustard', 'navy', 'olive', 'brown', 'black', 'ivory'];
/** JSON with sorted keys and no spaces, the same bytes the page signs. */
export const canonical = (v: any): string => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
/** The house's voices (model ids) an outside agent may speak with. */
export const VOICE_IDS = ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'Qwen/Qwen3.6-35B-A3B-FP8', 'Qwen/Qwen3.8-27B', 'Qwen/Qwen3-VL-30B-A3B-Instruct'];
