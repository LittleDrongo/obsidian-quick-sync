package workpool

import (
	"context"
	"sync"
	"time"
)

type rateLimiter struct {
	tokens chan signal
	stopCh chan signal
	once   sync.Once
}

func newRateLimiter(rps, burst int) *rateLimiter {
	l := &rateLimiter{
		tokens: make(chan signal, burst),
		stopCh: make(chan signal),
	}
	for range burst {
		l.tokens <- signal{}
	}

	interval := time.Second / time.Duration(rps)
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-l.stopCh:
				return
			case <-ticker.C:
				select {
				case l.tokens <- signal{}:
				default:
				}
			}
		}
	}()

	return l
}

func (l *rateLimiter) Wait(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-l.stopCh:
		return ErrPoolClosed
	case <-l.tokens:
		return nil
	}
}

func (l *rateLimiter) Stop() {
	l.once.Do(func() {
		close(l.stopCh)
	})
}
