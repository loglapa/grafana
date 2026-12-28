import { randomUUID } from 'node:crypto';

import { test, expect } from '@grafana/plugin-e2e';

test.use({
  openFeature: { flags: { 'dataviz.statRefresh': true } },
  launchOptions: {
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--disable-features=OverlayScrollbar'],
  },
});

test.describe('Stat refresh', { tag: ['@panels', '@stat'] }, () => {
  for (const { size, rowHeight } of [
    { size: 'medium', rowHeight: 128 },
    { size: 'small', rowHeight: 144 },
  ]) {
    test(`wraps wide ${size} stats into two rows with and without a scrollbar gutter`, async ({
      request,
      createDataSource,
      gotoDashboardPage,
    }) => {
      const uid = randomUUID();
      const datasource = await createDataSource({ type: 'grafana-testdata-datasource', name: `Stat ${uid}` });
      try {
        const response = await request.post('/api/dashboards/db', {
          data: {
            dashboard: {
              uid,
              title: `Stat ${uid}`,
              schemaVersion: 41,
              panels: [
                {
                  id: 1,
                  type: 'stat',
                  title: size,
                  gridPos: { x: 0, y: 0, w: 12, h: 10 },
                  datasource: { uid: datasource.uid, type: datasource.type },
                  targets: [{ refId: 'A', scenarioId: 'csv_content', csvContent: 'A,B,C,D\n10,20,30,40' }],
                  fieldConfig: { defaults: {}, overrides: [] },
                  options: {
                    size,
                    layout: 'wide',
                    graphMode: 'none',
                    reduceOptions: { calcs: ['lastNotNull'], values: false },
                  },
                },
              ],
            },
          },
        });
        expect(response.ok()).toBeTruthy();
        const dashboard = await gotoDashboardPage({ uid });
        const panel = dashboard.getPanelById('1').locator;
        const cells = panel.locator('[data-layout="wide"]');
        await expect(cells).toHaveCount(4);
        const scroller = cells.first().locator('../..');

        // Resize the panel around its chrome so Grafana supplies the real 400 x 180 layout inputs.
        await scroller.evaluate((element) => {
          const host = element.closest<HTMLElement>('[data-viz-panel-key]');
          if (!host || !(element instanceof HTMLElement)) {
            throw new Error('Expected the Stat scroll container inside a dashboard panel');
          }
          host.style.width = `${host.offsetWidth - element.offsetWidth + 400}px`;
          host.style.height = `${host.offsetHeight - element.offsetHeight + 180}px`;
          host.style.flex = 'none';
        });

        for (const scrollbarWidth of ['auto', 'none']) {
          await scroller.evaluate((element, width) => {
            element.style.setProperty('scrollbar-width', width, 'important');
          }, scrollbarWidth);

          await expect(async () => {
            const { width, height, available, scrollHeight, positions } = await scroller.evaluate((element) => {
              const origin = element.getBoundingClientRect();
              return {
                width: origin.width,
                height: origin.height,
                available: element.clientWidth,
                scrollHeight: element.scrollHeight,
                positions: Array.from(element.querySelectorAll('[data-layout]'), (cell) => {
                  const rect = cell.getBoundingClientRect();
                  return {
                    x: rect.left - origin.left,
                    y: rect.top - origin.top,
                    width: rect.width,
                    height: rect.height,
                    left: getComputedStyle(cell, '::before').content !== 'none',
                    top: getComputedStyle(cell, '::after').content !== 'none',
                  };
                }),
              };
            });
            expect(width).toBe(400);
            expect(height).toBe(180);
            expect(scrollHeight).toBe(2 * rowHeight);
            expect(available).toBeGreaterThanOrEqual(352);
            if (scrollbarWidth === 'auto') {
              expect(available).toBeLessThan(width);
            } else {
              expect(available).toBe(width);
            }
            const column = Math.floor(available / 2);
            expect(positions).toEqual([
              { x: 0, y: 0, width: column, height: rowHeight, left: false, top: false },
              { x: column, y: 0, width: column, height: rowHeight, left: true, top: false },
              { x: 0, y: rowHeight, width: column, height: rowHeight, left: false, top: true },
              { x: column, y: rowHeight, width: column, height: rowHeight, left: true, top: true },
            ]);
          }).toPass({ timeout: 10000 });
        }
      } finally {
        await request.delete(`/api/dashboards/uid/${uid}`);
        await request.delete(`/api/datasources/uid/${datasource.uid}`);
      }
    });
  }
});
