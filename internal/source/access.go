package source

import (
	"context"
	"sort"

	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	authorization "k8s.io/client-go/kubernetes/typed/authorization/v1"
)

// AccessReviewer asks the API server using the connection's existing credentials,
// including configured impersonation. It never performs the reviewed operation.
type AccessReviewer interface {
	ReviewAccess(context.Context, string, authorizationv1.ResourceAttributes, *AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error)
}

type AccessServiceAccounts struct {
	Names []string `json:"names"`
	More  bool     `json:"more,omitempty"`
}

type AccessIdentityLister interface {
	ListAccessServiceAccounts(context.Context, string, string) (AccessServiceAccounts, error)
}

func (o *ClusterOpener) ListAccessServiceAccounts(ctx context.Context, cluster, namespace string) (AccessServiceAccounts, error) {
	c, err := o.cluster(cluster)
	if err != nil {
		return AccessServiceAccounts{}, err
	}
	return c.listAccessServiceAccounts(ctx, namespace)
}

func (c *Cluster) listAccessServiceAccounts(ctx context.Context, namespace string) (AccessServiceAccounts, error) {
	res := Resolved{GVR: schema.GroupVersionResource{Version: "v1", Resource: "serviceaccounts"}, Namespaced: true, Metadata: true}
	rc, err := c.restClient(res.GVR.GroupVersion())
	if err != nil {
		return AccessServiceAccounts{}, err
	}
	body, err := c.request(rc, res, namespace, "", "").Param("limit", "200").DoRaw(ctx)
	if err != nil {
		return AccessServiceAccounts{}, statusError(body, err)
	}
	table, err := decodeTableOrList(body)
	if err != nil {
		return AccessServiceAccounts{}, err
	}
	out := AccessServiceAccounts{Names: []string{}, More: table.cont != "" || len(table.items) > 200}
	for _, item := range table.items[:min(len(table.items), 200)] {
		out.Names = append(out.Names, item.Object.GetName())
	}
	sort.Strings(out.Names)
	return out, nil
}

// A nil subject reviews the current connection. A non-nil subject is carried in
// the review body, never installed as credentials or impersonation headers.
type AccessSubject struct {
	User   string
	Groups []string
}

func (o *ClusterOpener) ReviewAccess(ctx context.Context, cluster string, attributes authorizationv1.ResourceAttributes, subject *AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error) {
	c, err := o.cluster(cluster)
	if err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	return c.ReviewAccess(ctx, attributes, subject)
}

func (c *Cluster) ReviewAccess(ctx context.Context, attributes authorizationv1.ResourceAttributes, subject *AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error) {
	client, err := authorization.NewForConfigAndClient(c.Config, c.http)
	if err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	if subject != nil {
		review, err := client.SubjectAccessReviews().Create(ctx, &authorizationv1.SubjectAccessReview{Spec: authorizationv1.SubjectAccessReviewSpec{ResourceAttributes: &attributes, User: subject.User, Groups: subject.Groups}}, metav1.CreateOptions{})
		if err != nil {
			return authorizationv1.SubjectAccessReviewStatus{}, err
		}
		return review.Status, nil
	}
	review, err := client.SelfSubjectAccessReviews().Create(ctx, &authorizationv1.SelfSubjectAccessReview{Spec: authorizationv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &attributes}}, metav1.CreateOptions{})
	if err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	return review.Status, nil
}
