package workpool

import (
	"context"
	"sync/atomic"
	"time"
)

type TaskResult struct {
	Err        error
	PanicValue any
	PanicStack []byte
	WorkerID   int64
	StartedAt  time.Time
	FinishedAt time.Time
}

type Task struct {
	done   chan signal
	result atomic.Pointer[TaskResult]
}

func (t *Task) Done() <-chan signal {
	return t.done
}

func (t *Task) Wait(ctx context.Context) (TaskResult, error) {
	select {
	case <-t.done:
		res := t.result.Load()
		if res == nil {
			return TaskResult{}, nil
		}
		return *res, nil
	case <-ctx.Done():
		return TaskResult{}, ctx.Err()
	}
}

func newTask() *Task {
	return &Task{done: make(chan signal)}
}
