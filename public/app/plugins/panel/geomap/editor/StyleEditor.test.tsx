import { render, screen } from 'test/test-utils';

import { FieldType, toDataFrame } from '@grafana/data';
import { mockComboboxRect } from '@grafana/test-utils';

import { defaultStyleConfig } from '../style/types';

import { StyleEditor } from './StyleEditor';

describe('StyleEditor size field options', () => {
  beforeEach(() => mockComboboxRect());

  async function openSizeOptions(sizeFieldType?: FieldType) {
    const frame = toDataFrame({
      fields: [
        { name: 'Population', type: FieldType.number, values: [42] },
        { name: 'City', type: FieldType.string, values: ['Oslo'] },
      ],
    });
    const { user } = render(
      <StyleEditor
        value={defaultStyleConfig}
        context={{ data: [frame] }}
        item={{ settings: { hideSymbol: true, sizeFieldType } }}
        onChange={jest.fn()}
      />
    );

    await user.click(screen.getByRole('combobox', { name: 'Size' }));
    expect(await screen.findByRole('option', { name: 'Population' })).toBeInTheDocument();
  }

  it('offers only numeric fields when the marker size filter is set', async () => {
    await openSizeOptions(FieldType.number);
    expect(screen.queryByRole('option', { name: 'City' })).not.toBeInTheDocument();
  });

  it('keeps string fields available for layers without a size filter', async () => {
    await openSizeOptions();
    expect(screen.getByRole('option', { name: 'City' })).toBeInTheDocument();
  });
});
