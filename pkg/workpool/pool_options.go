package workpool

import "fmt"

type OnFullPolicy int

const (
	OnFullBlock OnFullPolicy = iota
	OnFullFailFast
	OnFullDropNewest
)

type PanicHandler func(recovered any)

type Options struct {
	Workers      int
	QueueSize    int
	ErrorBuffer  int
	OnFull       OnFullPolicy
	RateLimitRPS int
	RateBurst    int
	OnPanic      PanicHandler
}

func (o Options) validate() error {
	if o.Workers <= 0 {
		return fmt.Errorf("workpool: workers must be > 0")
	}
	if o.QueueSize < 0 {
		return fmt.Errorf("workpool: queue size must be >= 0")
	}
	if o.ErrorBuffer < 0 {
		return fmt.Errorf("workpool: error buffer must be >= 0")
	}
	if o.OnFull < OnFullBlock || o.OnFull > OnFullDropNewest {
		return fmt.Errorf("workpool: invalid OnFull policy")
	}
	if o.RateLimitRPS < 0 {
		return fmt.Errorf("workpool: rate limit must be >= 0")
	}
	return nil
}
