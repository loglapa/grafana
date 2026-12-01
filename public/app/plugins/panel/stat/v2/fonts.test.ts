import { INTER_TIGHT_FONT_FAMILY } from './fonts';

describe('Inter Tight font family', () => {
  it('falls back to Inter', () => {
    expect(INTER_TIGHT_FONT_FAMILY).toMatch(/^'Inter Tight', 'Inter'/);
  });
});
