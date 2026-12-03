package workpool

import (
	"errors"
	"fmt"
)

var (
	ErrPoolClosed        = errors.New("workpool: pool is closed")
	ErrAlreadyShutdown   = errors.New("workpool: shutdown already started")
	ErrQueueFull         = errors.New("workpool: queue is full")
	ErrResizeNonPositive = errors.New("workpool: resize requires workers > 0")
	ErrNilJob            = errors.New("workpool: job is nil")
	ErrTaskDropped       = errors.New("workpool: task was dropped by backpressure policy")
)

type PanicError struct {
	Recovered any
	Stack     []byte
}

func (e *PanicError) Error() string {
	return fmt.Sprintf("workpool: panic recovered: %v", e.Recovered)
}
