package workpool

import (
	"context"
	"os"
	osSignal "os/signal"
	"syscall"
	"time"
)

type ServeOptions struct {
	OnStartShutdown func(os.Signal)
	OnEndShutdown   func()
	TimeOut         time.Duration
}

func (p *Pool) watchShutdownSignals(signals ...os.Signal) {
	if len(signals) == 0 {
		signals = []os.Signal{os.Interrupt, syscall.SIGTERM}
	}

	sigCh := make(chan os.Signal, 1)
	osSignal.Notify(sigCh, signals...)

	go func() {
		sig := <-sigCh
		osSignal.Stop(sigCh)

		select {
		case p.shutdownSignal <- sig:
		default:
		}

		if p.beginShutdown() {
			p.wakeAllWaiters()
		}
	}()
}

func (p *Pool) Serve(options ServeOptions) error {
	sig := <-p.shutdownSignal

	if options.OnStartShutdown != nil {
		options.OnStartShutdown(sig)
	}

	err := p.Shutdown(options.TimeOut)

	if options.OnEndShutdown != nil {
		options.OnEndShutdown()
	}

	return err
}

func (p *Pool) Shutdown(timeOut time.Duration) error {
	shutdownCtx := context.Background()
	cancel := func() {}

	if timeOut > 0 {
		shutdownCtx, cancel = context.WithTimeout(context.Background(), timeOut)
	}
	defer cancel()

	return p.ShutdownContext(shutdownCtx)
}

func (p *Pool) beginShutdown() bool {
	if !p.shutdownStarted.CompareAndSwap(false, true) {
		return false
	}

	close(p.stop)
	return true
}

func (p *Pool) ShutdownContext(ctx context.Context) error {
	p.beginShutdown()
	p.wakeAllWaiters()

	drained := make(chan signal)
	go func() {
		p.wg.Wait()
		close(drained)
	}()

	select {
	case <-drained:
		if p.limiter != nil {
			p.limiter.Stop()
		}
		return nil

	case <-ctx.Done():
		close(p.done)
		p.wakeAllWaiters()

		<-drained

		if p.limiter != nil {
			p.limiter.Stop()
		}

		return ctx.Err()
	}
}
