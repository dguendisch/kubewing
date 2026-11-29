package tape

import (
	"context"
	"errors"
	"sort"

	"github.com/dguendisch/kubewing/internal/source"
	authorizationv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// ReviewAccess supplies deterministic authorization responses for offline UI
// development. An unknown resource simulates a review endpoint failure.
func (o *Opener) ReviewAccess(ctx context.Context, _ string, a authorizationv1.ResourceAttributes, subject *source.AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error) {
	if err := ctx.Err(); err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	if a.Resource == "unavailable" {
		return authorizationv1.SubjectAccessReviewStatus{}, errors.New("access review endpoint is unavailable")
	}
	if subject != nil && subject.User == "review-forbidden" {
		return authorizationv1.SubjectAccessReviewStatus{}, apierrors.NewForbidden(schema.GroupResource{Group: "authorization.k8s.io", Resource: "subjectaccessreviews"}, "", errors.New("review creation forbidden"))
	}
	if a.Resource == "incomplete" {
		return authorizationv1.SubjectAccessReviewStatus{EvaluationError: "authorization webhook timed out"}, nil
	}
	allowed := a.Verb == "get" || a.Verb == "list" || a.Verb == "watch"
	reason := "tape authorization: read access only"
	if subject != nil {
		reason += " for " + subject.User
	}
	return authorizationv1.SubjectAccessReviewStatus{Allowed: allowed, Reason: reason}, nil
}

func (o *Opener) ListAccessServiceAccounts(ctx context.Context, cluster, namespace string) (source.AccessServiceAccounts, error) {
	resource, _, err := o.ResolveKind(cluster, "v1", "ServiceAccount")
	if err != nil {
		return source.AccessServiceAccounts{}, err
	}
	items, err := o.ListMetadata(ctx, cluster, resource, namespace, "", "")
	if err != nil {
		return source.AccessServiceAccounts{}, err
	}
	out := source.AccessServiceAccounts{Names: []string{}, More: len(items) > 200}
	for _, item := range items[:min(len(items), 200)] {
		out.Names = append(out.Names, item.GetName())
	}
	sort.Strings(out.Names)
	return out, nil
}
