import { createCn } from 'cn/config';

// The project's own type scale (global.css @theme) must count as font sizes, or a later text colour such as
// text-foreground evicts text-metric-lg as if both set the colour.
export const PROJECT_FONT_SIZES = ['micro', 'title', 'metric-md', 'metric-lg', 'display'] as const;

export const cn = createCn({
  extend: { classGroups: { 'font-size': [{ text: [...PROJECT_FONT_SIZES] }] } },
});
