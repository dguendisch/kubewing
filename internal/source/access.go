package source

import (
	"context"

	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	authorization "k8s.io/client-go/kubernetes/typed/authorization/v1"
)

// AccessReviewer asks the API server using the connection's existing credentials,
// including configured impersonation. It never performs the reviewed operation.
type AccessReviewer interface {
	ReviewAccess(context.Context, string, authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error)
}

func (o *ClusterOpener) ReviewAccess(ctx context.Context, cluster string, attributes authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
	c, err := o.cluster(cluster)
	if err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	return c.ReviewAccess(ctx, attributes)
}

func (c *Cluster) ReviewAccess(ctx context.Context, attributes authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
	client, err := authorization.NewForConfigAndClient(c.Config, c.http)
	if err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	review, err := client.SelfSubjectAccessReviews().Create(ctx, &authorizationv1.SelfSubjectAccessReview{Spec: authorizationv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &attributes}}, metav1.CreateOptions{})
	if err != nil {
		return authorizationv1.SubjectAccessReviewStatus{}, err
	}
	return review.Status, nil
}
