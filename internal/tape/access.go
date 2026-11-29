package tape

import (
	"context"
	"errors"

	authorizationv1 "k8s.io/api/authorization/v1"
)

// ReviewAccess supplies deterministic authorization responses for offline UI
// development. An unknown resource simulates a review endpoint failure.
func (o *Opener) ReviewAccess(ctx context.Context, _ string, a authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
	if err := ctx.Err(); err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	if a.Resource == "unavailable" {
		return authorizationv1.SubjectAccessReviewStatus{}, errors.New("access review endpoint is unavailable")
	}
	if a.Resource == "incomplete" {
		return authorizationv1.SubjectAccessReviewStatus{EvaluationError: "authorization webhook timed out"}, nil
	}
	allowed := a.Verb == "get" || a.Verb == "list" || a.Verb == "watch"
	reason := "tape authorization: read access only"
	return authorizationv1.SubjectAccessReviewStatus{Allowed: allowed, Reason: reason}, nil
}
