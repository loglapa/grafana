import { act, renderHook, waitFor } from '@testing-library/react';
import { HttpResponse, delay, http } from 'msw';
import { getWrapper } from 'test/test-utils';

import { DataFrameView } from '@grafana/data';
import { config } from '@grafana/runtime';
import server from '@grafana/test-utils/server';
import { provisioningAPIv0alpha1 } from 'app/api/clients/provisioning/v0alpha1';
import { AnnoKeyManagerKind, ManagerKind } from 'app/features/apiserver/types';
import { type DashboardTreeSelection } from 'app/features/browse-dashboards/types';
import { type DashboardQueryResult, type QueryResponse } from 'app/features/search/service/types';
import { type SearchHit, toDashboardResults } from 'app/features/search/service/unified';
import { useSearchStateManager } from 'app/features/search/state/SearchStateManager';
import { configureStore } from 'app/store/configureStore';

import { setupProvisioningMswServer } from '../mocks/server';

import { useSelectionProvisioningStatus } from './useSelectionProvisioningStatus';

setupProvisioningMswServer();

type Kind = 'folder' | 'dashboard';
type Selection = Omit<DashboardTreeSelection, 'panel' | '$all'>;

const REPO = { kind: ManagerKind.Repo, id: 'my-repo' };

const hit = (kind: Kind, uid: string, managedBy?: SearchHit['managedBy']): SearchHit => ({
  resource: `${kind}s`,
  name: uid,
  title: uid,
  folder: 'general',
  tags: [],
  field: {},
  url: '',
  managedBy,
});

/** The loaded search result, built the way the searcher builds it. An unmanaged hit comes first. */
function loadedRows(): QueryResponse {
  const hits = [
    hit('folder', 'f-plain'),
    hit('folder', 'f-repo', REPO),
    hit('dashboard', 'd-plain'),
    hit('dashboard', 'd-repo', REPO),
    // A dashboard can share its folder's UID
    hit('folder', 'shared', REPO),
    hit('dashboard', 'shared'),
  ];

  return {
    view: new DataFrameView<DashboardQueryResult>(toDashboardResults({ totalHits: hits.length, hits }, '')),
    totalRows: hits.length,
    loadMoreItems: () => Promise.resolve(),
    isItemLoaded: () => true,
  };
}

const select = ({ folder = [], dashboard = [] }: Partial<Record<Kind, string[]>>): Selection => ({
  folder: Object.fromEntries(folder.map((uid) => [uid, true])),
  dashboard: Object.fromEntries(dashboard.map((uid) => [uid, true])),
});

/**
 * Answers the per-item lookups and records each as `kind:uid`, in order. Items in `provisioned`
 * answer as repository-managed. `hold` keeps one item's answer back until released.
 */
function recordLookups(provisioned: string[] = []) {
  const lookups: string[] = [];
  const gates = new Map<string, Promise<void>>();

  const answer = async (kind: Kind, uid: string) => {
    lookups.push(`${kind}:${uid}`);
    await gates.get(uid);
    // A real response arrives in its own task. Without that, every lookup of a check resolves
    // before React renders, and a check that restarts on each answer would go unnoticed.
    await delay(1);
    const annotations = provisioned.includes(uid) ? { [AnnoKeyManagerKind]: ManagerKind.Repo } : {};
    return HttpResponse.json({ metadata: { name: uid, annotations }, spec: { title: uid }, access: {} });
  };

  server.use(
    http.get<{ uid: string }>(
      '/apis/dashboard.grafana.app/:version/namespaces/:namespace/dashboards/:uid/dto',
      ({ params }) => answer('dashboard', params.uid)
    ),
    http.get<{ uid: string }>('/apis/folder.grafana.app/:version/namespaces/:namespace/folders/:uid', ({ params }) =>
      answer('folder', params.uid)
    )
  );

  return {
    lookups,
    hold(uid: string) {
      let release!: () => void;
      gates.set(uid, new Promise<void>((resolve) => (release = resolve)));
      return () => release();
    },
  };
}

describe('useSelectionProvisioningStatus', () => {
  const originalProvisioningEnabled = config.provisioningEnabled;
  let store: ReturnType<typeof configureStore>;

  beforeEach(async () => {
    config.provisioningEnabled = true;

    const [, searchStateManager] = renderHook(() => useSearchStateManager()).result.current;
    act(() => searchStateManager.setState({ query: 'dash', result: loadedRows() }));

    store = configureStore();
    // The check restarts when the repository settings arrive, which would repeat a lookup that is
    // still in flight. Have them loaded first.
    await store.dispatch(provisioningAPIv0alpha1.endpoints.getFrontendSettings.initiate());
  });

  afterEach(() => {
    config.provisioningEnabled = originalProvisioningEnabled;
  });

  /** Renders the hook over a search that has loaded `loadedRows()`. */
  const renderStatus = (selection: Selection) =>
    renderHook((selectedItems: Selection) => useSelectionProvisioningStatus(selectedItems, false), {
      initialProps: selection,
      wrapper: getWrapper({ store }),
    });

  it.each([
    {
      name: 'repository-managed items as provisioned',
      selection: select({ folder: ['f-repo'], dashboard: ['d-repo'] }),
      expected: { hasProvisioned: true, hasNonProvisioned: false },
    },
    {
      name: 'unmanaged items as not provisioned',
      selection: select({ folder: ['f-plain'], dashboard: ['d-plain'] }),
      expected: { hasProvisioned: false, hasNonProvisioned: true },
    },
    {
      name: 'a dashboard by its own row when a managed folder shares its UID',
      selection: select({ dashboard: ['shared'] }),
      expected: { hasProvisioned: false, hasNonProvisioned: true },
    },
  ])('reports $name from the search rows, without a request per item', async ({ selection, expected }) => {
    const { lookups } = recordLookups();
    const { result } = renderStatus(selection);

    await waitFor(() => expect(result.current).toEqual(expected));
    expect(lookups).toEqual([]);
  });

  it('looks up each selected item that the search rows do not hold, once', async () => {
    const { lookups } = recordLookups(['old-folder', 'old-1', 'old-2']);
    const { result } = renderStatus(select({ folder: ['old-folder'], dashboard: ['old-1', 'old-2'] }));

    await waitFor(() => expect(result.current).toEqual({ hasProvisioned: true, hasNonProvisioned: false }));
    expect(lookups).toEqual(['folder:old-folder', 'dashboard:old-1', 'dashboard:old-2']);
  });

  it('stops a check once a newer selection replaces it', async () => {
    const { lookups, hold } = recordLookups(['later']);
    const releaseFirst = hold('first');
    const { result, rerender } = renderStatus(select({ dashboard: ['first', 'second'] }));
    await waitFor(() => expect(lookups).toEqual(['dashboard:first']));

    rerender(select({ dashboard: ['d-plain'] }));
    await waitFor(() => expect(result.current).toEqual({ hasProvisioned: false, hasNonProvisioned: true }));

    releaseFirst();
    // A lookup issued after the release: by the time it settles, a check that was still running
    // would have asked for `second`.
    rerender(select({ dashboard: ['d-plain', 'later'] }));
    await waitFor(() => expect(result.current).toEqual({ hasProvisioned: true, hasNonProvisioned: true }));
    expect(lookups).toEqual(['dashboard:first', 'dashboard:later']);
  });
});
