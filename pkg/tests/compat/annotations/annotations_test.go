package annotations

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	annotationv1 "github.com/grafana/grafana/apps/annotation/pkg/apis/annotation/v1beta1"
	"github.com/grafana/grafana/pkg/api/dtos"
	annotationmodels "github.com/grafana/grafana/pkg/services/annotations"
	"github.com/grafana/grafana/pkg/tests/apis"
	"github.com/grafana/grafana/pkg/tests/compat"
)

func TestMain(m *testing.M) {
	compat.Main(m)
}

func TestCompatSetup(t *testing.T) {
	dir := compat.Dir(t)
	client := newClient(t)

	dashboard := map[string]any{
		"apiVersion": dashboardAPIVersion,
		"kind":       "Dashboard",
		"metadata":   map[string]any{"name": dashboardUID},
		"spec": map[string]any{
			"title":         "Compatibility annotation dashboard",
			"schemaVersion": 41,
			"panels": []any{
				map[string]any{"id": panelID, "type": "text", "title": "Annotation panel"},
			},
		},
	}
	var created metav1.PartialObjectMetadata
	client.request(http.MethodPost, client.dashboardsPath(), dashboard, http.StatusCreated, &created)
	require.Equal(t, dashboardUID, created.Name)

	var point struct {
		ID int64 `json:"id"`
	}
	client.request(http.MethodPost, legacyPath, dtos.PostAnnotationsCmd{
		Text: initialPoint.Text,
		Time: initialPoint.Time,
		Tags: initialPoint.Tags,
	}, http.StatusOK, &point)

	var region annotationv1.Annotation
	client.request(http.MethodPost, client.kubePath(annotationAPIVersion), annotationv1.Annotation{
		TypeMeta: metav1.TypeMeta{APIVersion: annotationAPIVersion, Kind: "Annotation"},
		ObjectMeta: metav1.ObjectMeta{
			GenerateName: "a-",
			Namespace:    client.namespace,
		},
		Spec: initialRegion,
	}, http.StatusCreated, &region)
	regionID, err := strconv.ParseInt(strings.TrimPrefix(region.Name, "a-"), 10, 64)
	require.NoError(t, err)
	require.Equal(t, annotationName(regionID), region.Name)

	ids := fixtureIDs{Point: point.ID, Region: regionID}
	checkFixtureIDs(t, ids)
	client.requireAnnotation(ids.Point, initialPoint)
	client.requireAnnotation(ids.Region, initialRegion)
	data, err := json.Marshal(ids)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(manifestPath(dir), data, 0o600))
}

func TestCompatUpdate(t *testing.T) {
	ids := readFixtureIDs(t)
	client := newClient(t)
	point := client.requireAnnotation(ids.Point, initialPoint)
	client.requireAnnotation(ids.Region, initialRegion)
	require.Equal(t, []int64{ids.Point}, client.listTaggedIDs(initialPoint.Tags...), "original point tags")
	require.Equal(t, []int64{ids.Region}, client.listTaggedIDs(initialRegion.Tags...), "original region tags")
	client.requireDashboardRegion(ids.Region)

	point.Spec = updatedPoint
	client.request(http.MethodPut, client.kubePath(annotationAPIVersion)+"/"+point.Name, point, http.StatusOK, nil)
	client.requireAnnotation(ids.Point, updatedPoint)
	client.requireAnnotation(ids.Region, initialRegion)

	client.request(http.MethodPut, legacyAnnotationPath(ids.Region), dtos.UpdateAnnotationsCmd{
		Text:    updatedRegion.Text,
		Time:    updatedRegion.Time,
		TimeEnd: *updatedRegion.TimeEnd,
		Tags:    updatedRegion.Tags,
	}, http.StatusOK, nil)

	client.requireAnnotation(ids.Point, updatedPoint)
	client.requireAnnotation(ids.Region, updatedRegion)
}

func TestCompatVerify(t *testing.T) {
	ids := readFixtureIDs(t)
	client := newClient(t)
	client.requireAnnotation(ids.Point, updatedPoint)
	client.requireAnnotation(ids.Region, updatedRegion)
	require.Equal(t, []int64{ids.Point}, client.listTaggedIDs(updatedPoint.Tags...), "updated point tags")
	require.Equal(t, []int64{ids.Region}, client.listTaggedIDs(updatedRegion.Tags...), "updated region tags")
	require.Empty(t, client.listTaggedIDs(initialPoint.Tags...), "original point tags")
	require.Empty(t, client.listTaggedIDs(initialRegion.Tags...), "original region tags")
	client.requireDashboardRegion(ids.Region)

	client.request(http.MethodDelete, client.kubePath(annotationAPIVersion)+"/"+annotationName(ids.Point), nil, http.StatusOK, nil)
	client.requireMissingAnnotation(ids.Point)
	client.requireAnnotation(ids.Region, updatedRegion)

	client.request(http.MethodDelete, legacyAnnotationPath(ids.Region), nil, http.StatusOK, nil)
	client.requireMissingAnnotation(ids.Region)
	client.request(http.MethodDelete, client.dashboardsPath()+"/"+dashboardUID, nil, http.StatusOK, nil)
}

const (
	annotationAPIGroup   = "annotation.grafana.app"
	annotationAPIVersion = annotationAPIGroup + "/v1beta1"
	dashboardAPIVersion  = "dashboard.grafana.app/v1"
	legacyPath           = "/api/annotations"
	dashboardUID         = "compat-annotation-dashboard"
	panelID              = int64(7)
)

var (
	// The legacy SQL store exposes a point with equal start and end times.
	initialPoint = annotationv1.AnnotationSpec{
		Text:    "Compatibility org annotation",
		Time:    1740000000123,
		TimeEnd: new(int64(1740000000123)),
		Tags:    []string{"compat:point", "phase:setup"},
	}
	updatedPoint = annotationv1.AnnotationSpec{
		Text:    "Compatibility org annotation rewritten",
		Time:    initialPoint.Time,
		TimeEnd: initialPoint.TimeEnd,
		Tags:    []string{"compat:point", "phase:update"},
	}
	initialRegion = annotationv1.AnnotationSpec{
		Text:         "Compatibility panel annotation",
		Time:         1740000010234,
		TimeEnd:      new(int64(1740000012345)),
		DashboardUID: new(dashboardUID),
		PanelID:      new(panelID),
		Tags:         []string{"compat:region", "phase:setup"},
	}
	updatedRegion = annotationv1.AnnotationSpec{
		Text:         "Compatibility panel annotation rewritten",
		Time:         1740000020345,
		TimeEnd:      new(int64(1740000024567)),
		DashboardUID: new(dashboardUID),
		PanelID:      new(panelID),
		Tags:         []string{"compat:region", "phase:update"},
	}
)

func (c *annotationClient) requireAnnotation(id int64, want annotationv1.AnnotationSpec) *annotationv1.Annotation {
	t := c.t
	t.Helper()

	var legacy annotationmodels.ItemDTO
	c.request(http.MethodGet, legacyAnnotationPath(id), nil, http.StatusOK, &legacy)
	require.Equal(t, id, legacy.ID)
	require.Equal(t, want.Text, legacy.Text)
	require.Equal(t, want.Time, legacy.Time)
	require.Equal(t, *want.TimeEnd, legacy.TimeEnd)
	if want.DashboardUID == nil {
		require.Empty(t, legacy.DashboardUID)
		require.Zero(t, legacy.PanelID)
	} else {
		require.Equal(t, want.DashboardUID, legacy.DashboardUID)
		require.Equal(t, *want.PanelID, legacy.PanelID)
	}
	require.ElementsMatch(t, want.Tags, legacy.Tags)

	var preferred annotationv1.Annotation
	for _, apiVersion := range c.apiVersions {
		var resource annotationv1.Annotation
		c.request(http.MethodGet, c.kubePath(apiVersion)+"/"+annotationName(id), nil, http.StatusOK, &resource)
		require.Equal(t, annotationName(id), resource.Name)
		require.Equal(t, strconv.FormatInt(id, 10), resource.Labels["grafana.app/legacyID"])
		require.Equal(t, want.Text, resource.Spec.Text)
		require.Equal(t, want.Time, resource.Spec.Time)
		require.Equal(t, want.TimeEnd, resource.Spec.TimeEnd)
		require.Equal(t, want.DashboardUID, resource.Spec.DashboardUID)
		require.Equal(t, want.PanelID, resource.Spec.PanelID)
		require.ElementsMatch(t, want.Tags, resource.Spec.Tags)
		require.Equal(t, apiVersion, resource.APIVersion)
		if apiVersion == annotationAPIVersion {
			preferred = resource
		}
	}
	return &preferred
}

func (c *annotationClient) listTaggedIDs(tags ...string) []int64 {
	c.t.Helper()
	query := url.Values{"tags": tags}
	var annotations []annotationmodels.ItemDTO
	c.request(http.MethodGet, legacyPath+"?"+query.Encode(), nil, http.StatusOK, &annotations)
	ids := make([]int64, 0, len(annotations))
	for _, annotation := range annotations {
		ids = append(ids, annotation.ID)
	}
	return ids
}

func (c *annotationClient) requireDashboardRegion(id int64) {
	t := c.t
	t.Helper()
	query := url.Values{"dashboardUID": {dashboardUID}}.Encode()

	var legacy []annotationmodels.ItemDTO
	c.request(http.MethodGet, legacyPath+"?"+query, nil, http.StatusOK, &legacy)
	require.Len(t, legacy, 1, "legacy dashboard annotations")
	require.Equal(t, id, legacy[0].ID)

	for _, apiVersion := range c.apiVersions {
		path := fmt.Sprintf("/apis/%s/namespaces/%s/search?%s", apiVersion, c.namespace, query)
		var result annotationv1.AnnotationList
		c.request(http.MethodGet, path, nil, http.StatusOK, &result)
		require.Len(t, result.Items, 1, "dashboard annotation search for %s", apiVersion)
		require.Equal(t, annotationName(id), result.Items[0].Name, apiVersion)
	}
}

func (c *annotationClient) requireMissingAnnotation(id int64) {
	c.t.Helper()
	c.request(http.MethodGet, legacyAnnotationPath(id), nil, http.StatusNotFound, nil)
	for _, apiVersion := range c.apiVersions {
		c.request(http.MethodGet, c.kubePath(apiVersion)+"/"+annotationName(id), nil, http.StatusNotFound, nil)
	}
}

type fixtureIDs struct {
	Point  int64 `json:"point"`
	Region int64 `json:"region"`
}

func readFixtureIDs(t *testing.T) fixtureIDs {
	t.Helper()
	data, err := os.ReadFile(manifestPath(compat.Dir(t))) // #nosec G304 -- controlled test directory
	require.NoError(t, err)
	var ids fixtureIDs
	require.NoError(t, json.Unmarshal(data, &ids))
	checkFixtureIDs(t, ids)
	return ids
}

func checkFixtureIDs(t *testing.T, ids fixtureIDs) {
	t.Helper()
	require.Positive(t, ids.Point)
	require.Positive(t, ids.Region)
	require.NotEqual(t, ids.Point, ids.Region)
}

func manifestPath(dir string) string {
	return filepath.Join(dir, "annotations.json")
}

func annotationName(id int64) string {
	return fmt.Sprintf("a-%d", id)
}

func legacyAnnotationPath(id int64) string {
	return fmt.Sprintf("%s/%d", legacyPath, id)
}

type annotationClient struct {
	t           *testing.T
	helper      *apis.K8sTestHelper
	namespace   string
	apiVersions []string
}

func newClient(t *testing.T) *annotationClient {
	t.Helper()
	t.Setenv("GF_ANNOTATIONS_APP_PLATFORM_ENABLED", "true")
	h := compat.NewHelper(t)
	served := compat.Served(t, h)[schema.GroupResource{Group: annotationAPIGroup, Resource: "annotations"}]
	require.Subset(t, served.Versions, []string{"v0alpha1", "v1beta1"})
	versions := make([]string, 0, len(served.Versions))
	for _, version := range served.Versions {
		versions = append(versions, annotationAPIGroup+"/"+version)
	}
	return &annotationClient{
		t:           t,
		helper:      h,
		namespace:   h.Namespacer(h.Org1.Admin.Identity.GetOrgID()),
		apiVersions: versions,
	}
}

func (c *annotationClient) kubePath(apiVersion string) string {
	return fmt.Sprintf("/apis/%s/namespaces/%s/annotations", apiVersion, c.namespace)
}

func (c *annotationClient) dashboardsPath() string {
	return fmt.Sprintf("/apis/%s/namespaces/%s/dashboards", dashboardAPIVersion, c.namespace)
}

func (c *annotationClient) request(method, path string, payload any, status int, result any) {
	t := c.t
	t.Helper()
	var body []byte
	if payload != nil {
		var err error
		body, err = json.Marshal(payload)
		require.NoError(t, err)
	}
	res := apis.DoRequest(c.helper, apis.RequestParams{
		User: c.helper.Org1.Admin, Method: method, Path: path, Body: body, Accept: "application/json",
	}, (*json.RawMessage)(nil))
	require.Equal(t, status, res.Response.StatusCode, "%s %s: %s", method, path, res.Body)
	if result != nil {
		require.NoError(t, json.Unmarshal(res.Body, result), "%s %s: %s", method, path, res.Body)
	}
}
