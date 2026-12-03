package workpool

import "context"

type workerIDKey signal

func WorkerID(ctx context.Context) (int64, bool) {
	v, ok := ctx.Value(workerIDKey{}).(int64)
	return v, ok
}
