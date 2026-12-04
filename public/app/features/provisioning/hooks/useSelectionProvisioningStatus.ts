import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { API_GROUP, API_VERSION } from '@grafana/api-clients/rtkq/folder/v1beta1';
import { config } from '@grafana/runtime';
import { CORE_KINDS } from 'app/core/kinds/coreKinds';
import { ScopedResourceClient } from 'app/features/apiserver/client';
import { isProvisionedDashboard as isProvisionedDashboardFromMeta } from 'app/features/browse-dashboards/api/isProvisioned';
import { type SelectedItemRef, getSelectedItemRefs } from 'app/features/browse-dashboards/utils/dashboards';
import { getDashboardAPI } from 'app/features/dashboard/api/dashboard_api';
import { useIsProvisionedInstance } from 'app/features/provisioning/hooks/useIsProvisionedInstance';
import { isItemManagedByRepository, isManagedByRepository } from 'app/features/provisioning/utils/managedResource';
import { type QueryResponse } from 'app/features/search/service/types';
import { extractManagerKind } from 'app/features/search/service/utils';
import { useSearchStateManager } from 'app/features/search/state/SearchStateManager';
import { useSelector } from 'app/types/store';

import { findItem } from '../../browse-dashboards/state/utils';
import { type DashboardTreeSelection } from '../../browse-dashboards/types';

type ProvisioningCache = Record<SelectedItemRef['kind'], Record<string, boolean>>;

/** Records what the loaded search rows say about each item, so those items need no request. */
function cacheSearchRows(view: QueryResponse['view'], cache: ProvisioningCache) {
  for (let i = 0; i < view.length; i++) {
    // The view reuses one row object, so read it straight away
    const { kind, uid, managedBy } = view.get(i);
    if (kind === 'folder' || kind === 'dashboard') {
      cache[kind][uid] = isItemManagedByRepository({ managedBy: extractManagerKind(managedBy) });
    }
  }
}

// A selection can outlive the search it was made in, so an item that the search rows no longer
// hold is looked up once.
export function useSelectionProvisioningStatus(
  selectedItems: Omit<DashboardTreeSelection, 'panel' | '$all'>,
  isParentProvisioned: boolean
) {
  const browseState = useSelector((state) => state.browseDashboards);
  const isProvisionedInstance = useIsProvisionedInstance();
  const [searchState, stateManager] = useSearchStateManager();
  const searchResult = searchState.result;
  const isSearching = stateManager.hasSearchFilters();
  const provisioningEnabled = config.provisioningEnabled;

  const [status, setStatus] = useState({ hasProvisioned: false, hasNonProvisioned: false });
  // A ref, not state: remembering an answer must not re-render and restart the check below
  const cache = useRef<ProvisioningCache>({ folder: {}, dashboard: {} });

  // Create folder resource client for k8s API
  const folderClient = useMemo(
    () =>
      new ScopedResourceClient({
        group: API_GROUP,
        version: API_VERSION,
        resource: CORE_KINDS.folder.resource,
      }),
    []
  );

  const findItemInState = useCallback(
    (kind: SelectedItemRef['kind'], uid: string) => {
      const item = findItem(browseState.rootItems?.items || [], browseState.childrenByParentUID, kind, uid);
      return item ? { parentUID: item.parentUID, managedBy: item.managedBy } : undefined;
    },
    [browseState]
  );

  const getFolderMeta = useCallback(
    async (uid: string) => {
      if (cache.current.folder[uid] !== undefined) {
        return cache.current.folder[uid];
      }
      try {
        const folder = await folderClient.get(uid);
        const result = isManagedByRepository(folder);
        cache.current.folder[uid] = result;
        return result;
      } catch {
        return false;
      }
    },
    [folderClient]
  );

  const getDashboardMeta = useCallback(async (uid: string) => {
    if (cache.current.dashboard[uid] !== undefined) {
      return cache.current.dashboard[uid];
    }
    try {
      const api = await getDashboardAPI();
      const dto = await api.getDashboardDTO(uid);
      const result = isProvisionedDashboardFromMeta(dto);
      cache.current.dashboard[uid] = result;
      return result;
    } catch {
      return false;
    }
  }, []);

  const checkItemProvisioning = useCallback(
    async (kind: SelectedItemRef['kind'], uid: string): Promise<boolean> => {
      if (isSearching) {
        return kind === 'folder' ? await getFolderMeta(uid) : await getDashboardMeta(uid);
      }

      const item = findItemInState(kind, uid);
      if (kind === 'folder') {
        return isItemManagedByRepository(item);
      }

      // Check parent folder first for dashboards
      const parent = item?.parentUID ? findItemInState('folder', item.parentUID) : undefined;
      if (isItemManagedByRepository(parent)) {
        return true;
      }

      return isItemManagedByRepository(item);
    },
    [isSearching, getFolderMeta, getDashboardMeta, findItemInState]
  );

  useEffect(() => {
    // Set when the selection changes again, so a check that is no longer wanted stops
    let superseded = false;

    const checkProvisioningStatus = async () => {
      // Early returns for simple cases
      if (isProvisionedInstance || isParentProvisioned) {
        setStatus({ hasProvisioned: true, hasNonProvisioned: false });
        return;
      }

      if (!provisioningEnabled) {
        setStatus({ hasProvisioned: false, hasNonProvisioned: true });
        return;
      }

      const refs = getSelectedItemRefs(selectedItems);

      // If no items selected
      if (refs.length === 0) {
        setStatus({ hasProvisioned: false, hasNonProvisioned: false });
        return;
      }

      if (isSearching && searchResult) {
        cacheSearchRows(searchResult.view, cache.current);
      }

      let hasProvisioned = false;
      let hasNonProvisioned = false;

      for (const { kind, uid } of refs) {
        const isProvisioned = await checkItemProvisioning(kind, uid);
        if (superseded) {
          return;
        }

        if (isProvisioned) {
          hasProvisioned = true;
        } else {
          hasNonProvisioned = true;
        }

        if (hasProvisioned && hasNonProvisioned) {
          // If we have both, we can stop checking
          break;
        }
      }

      setStatus({ hasProvisioned, hasNonProvisioned });
    };

    checkProvisioningStatus();

    return () => {
      superseded = true;
    };
  }, [
    selectedItems,
    isProvisionedInstance,
    isParentProvisioned,
    checkItemProvisioning,
    provisioningEnabled,
    isSearching,
    searchResult,
  ]);

  return {
    hasProvisioned: status.hasProvisioned,
    hasNonProvisioned: status.hasNonProvisioned,
  };
}
