package workpool

import (
	"context"
	"os"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"
)

type signal struct{}

type Pool struct {
	opts Options

	errs chan error
	stop chan signal
	done chan signal

	wg       sync.WaitGroup
	resizeMu sync.Mutex

	queueMu        sync.Mutex
	queue          []request
	notEmpty       chan signal
	notFull        chan signal
	waitingWorkers int
	quitPending    int

	shutdownSignal chan os.Signal
	limiter        *rateLimiter
	onPanic        PanicHandler

	shutdownStarted atomic.Bool
	workersRunning  atomic.Int64
	nextWorkerID    atomic.Int64
	runningJobs     atomic.Int64
	queuedJobs      atomic.Int64

	submitted     atomic.Uint64
	completed     atomic.Uint64
	failed        atomic.Uint64
	panics        atomic.Uint64
	droppedTasks  atomic.Uint64
	droppedErrors atomic.Uint64
}

func New(opts Options) (*Pool, error) {
	if err := opts.validate(); err != nil {
		return nil, err
	}
	if opts.RateLimitRPS > 0 && opts.RateBurst <= 0 {
		opts.RateBurst = opts.RateLimitRPS
	}

	p := &Pool{
		opts:           opts,
		errs:           make(chan error, opts.ErrorBuffer),
		stop:           make(chan signal),
		done:           make(chan signal),
		notEmpty:       make(chan signal),
		notFull:        make(chan signal),
		onPanic:        opts.OnPanic,
		shutdownSignal: make(chan os.Signal, 1),
	}
	if opts.RateLimitRPS > 0 {
		p.limiter = newRateLimiter(opts.RateLimitRPS, opts.RateBurst)
	}

	p.wg.Add(opts.Workers)
	p.workersRunning.Store(int64(opts.Workers))
	for range opts.Workers {
		go p.worker()
	}

	p.watchShutdownSignals()

	return p, nil
}

func (p *Pool) Submit(job Job, options JobOptions) error {
	_, err := p.enqueue(job, nil, options)
	return err
}

func (p *Pool) Go(job Job, options JobOptions) (*Task, error) {
	return p.enqueue(job, newTask(), options)
}

func (p *Pool) GoJobs(options JobOptions, jobs ...Job) ([]*Task, error) {
	tasks := make([]*Task, 0, len(jobs))

	for _, job := range jobs {
		task, err := p.Go(job, options)
		if err != nil {
			return tasks, err
		}
		tasks = append(tasks, task)
	}

	return tasks, nil
}

func (p *Pool) Resize(workers int) (int, error) {
	if workers <= 0 {
		return 0, ErrResizeNonPositive
	}

	p.resizeMu.Lock()
	defer p.resizeMu.Unlock()

	if p.isStopping() {
		return int(p.workersRunning.Load()), ErrPoolClosed
	}

	current := int(p.workersRunning.Load())
	delta := workers - current
	if delta == 0 {
		return current, nil
	}

	if delta > 0 {
		p.wg.Add(delta)
		p.workersRunning.Add(int64(delta))
		for range delta {
			go p.worker()
		}
		return workers, nil
	}

	p.queueMu.Lock()
	p.quitPending += -delta
	p.broadcastLocked(&p.notEmpty)
	p.queueMu.Unlock()
	p.workersRunning.Add(int64(delta))

	return workers, nil
}

func (p *Pool) Errors() <-chan error {
	return p.errs
}

func (p *Pool) DroppedTasks() uint64 {
	return p.droppedTasks.Load()
}

func (p *Pool) DroppedErrors() uint64 {
	return p.droppedErrors.Load()
}

func (p *Pool) Snapshot() Snapshot {
	return Snapshot{
		Timestamp:      time.Now(),
		Workers:        p.workersRunning.Load(),
		QueueLen:       int(p.queuedJobs.Load()),
		QueueCap:       p.opts.QueueSize,
		RunningJobs:    p.runningJobs.Load(),
		Submitted:      p.submitted.Load(),
		Completed:      p.completed.Load(),
		Failed:         p.failed.Load(),
		Panics:         p.panics.Load(),
		DroppedTasks:   p.droppedTasks.Load(),
		DroppedErrors:  p.droppedErrors.Load(),
		ShutdownActive: p.isStopping(),
		Progress:       uint64(p.queuedJobs.Load() + p.runningJobs.Load()),
	}
}

func (p *Pool) enqueue(job Job, task *Task, options JobOptions) (*Task, error) {
	if job == nil {
		return nil, ErrNilJob
	}

	ctx := options.Context
	if ctx == nil {
		ctx = context.Background()
	}

	req := request{
		ctx:      ctx,
		job:      job,
		task:     task,
		priority: options.Priority,
		onStart:  options.OnStart,
		onEnd:    options.OnEnd,
	}

	for {
		select {
		case <-p.stop:
			return nil, ErrPoolClosed
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}

		p.queueMu.Lock()
		if p.isStopping() {
			p.queueMu.Unlock()
			return nil, ErrPoolClosed
		}

		if p.canEnqueueLocked() {
			p.pushLocked(req)
			p.submitted.Add(1)
			p.broadcastLocked(&p.notEmpty)
			p.queueMu.Unlock()
			return task, nil
		}

		switch p.opts.OnFull {
		case OnFullFailFast:
			p.queueMu.Unlock()
			return nil, ErrQueueFull

		case OnFullDropNewest:
			p.droppedTasks.Add(1)
			p.queueMu.Unlock()

			if task != nil {
				p.finishTask(task, TaskResult{
					Err:        ErrTaskDropped,
					FinishedAt: time.Now(),
				})
				return task, nil
			}

			return nil, nil

		default:
			waitCh := p.notFull
			p.queueMu.Unlock()

			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-p.stop:
				return nil, ErrPoolClosed
			case <-waitCh:
			}
		}
	}
}

func (p *Pool) canEnqueueLocked() bool {
	if p.opts.QueueSize > 0 {
		return int(p.queuedJobs.Load()) < p.opts.QueueSize
	}
	return p.waitingWorkers > 0 && p.queuedJobs.Load() == 0
}

func (p *Pool) pushLocked(req request) {
	insertAt := len(p.queue)
	for i, queued := range p.queue {
		if req.priority > queued.priority {
			insertAt = i
			break
		}
	}

	p.queue = append(p.queue, request{})
	copy(p.queue[insertAt+1:], p.queue[insertAt:])
	p.queue[insertAt] = req
	p.queuedJobs.Add(1)
}

func (p *Pool) popLocked() (request, bool) {
	if len(p.queue) > 0 {
		req := p.queue[0]
		p.queue = p.queue[1:]
		p.queuedJobs.Add(-1)
		p.broadcastLocked(&p.notFull)
		return req, true
	}

	return request{}, false
}

func (p *Pool) wakeAllWaiters() {
	p.queueMu.Lock()
	defer p.queueMu.Unlock()
	p.broadcastLocked(&p.notEmpty)
	p.broadcastLocked(&p.notFull)
}

func (p *Pool) broadcastLocked(ch *chan signal) {
	close(*ch)
	*ch = make(chan signal)
}

func (p *Pool) finishTask(task *Task, result TaskResult) {
	if task == nil {
		return
	}
	task.result.Store(&result)
	close(task.done)
}

func (p *Pool) sendErr(err error) {
	select {
	case p.errs <- err:
	default:
		p.droppedErrors.Add(1)
	}
}

func (p *Pool) isStopping() bool {
	select {
	case <-p.stop:
		return true
	default:
		return false
	}
}

func (p *Pool) worker() {
	wid := p.nextWorkerID.Add(1)
	defer p.wg.Done()

	for {
		req, ok := p.dequeue()
		if !ok {
			return
		}
		p.runTask(req, wid)
	}
}

func (p *Pool) dequeue() (request, bool) {
	for {
		p.queueMu.Lock()

		select {
		case <-p.done:
			p.queueMu.Unlock()
			return request{}, false
		default:
		}

		if p.quitPending > 0 {
			p.quitPending--
			p.queueMu.Unlock()
			return request{}, false
		}

		if req, ok := p.popLocked(); ok {
			p.queueMu.Unlock()
			return req, true
		}

		if p.isStopping() {
			p.queueMu.Unlock()
			return request{}, false
		}

		waitCh := p.notEmpty
		p.waitingWorkers++
		p.queueMu.Unlock()

		select {
		case <-p.done:
		case <-p.stop:
		case <-waitCh:
		}

		p.queueMu.Lock()
		p.waitingWorkers--
		p.queueMu.Unlock()
	}
}

func (p *Pool) runTask(req request, wid int64) {
	p.runningJobs.Add(1)
	defer p.runningJobs.Add(-1)

	startedAt := time.Now()

	result := TaskResult{
		WorkerID:  wid,
		StartedAt: startedAt,
	}

	defer func() {
		result.FinishedAt = time.Now()
		if recovered := recover(); recovered != nil {
			pe := &PanicError{Recovered: recovered, Stack: debug.Stack()}
			p.panics.Add(1)
			p.failed.Add(1)
			result.Err = pe
			result.PanicValue = recovered
			result.PanicStack = pe.Stack
			if p.onPanic != nil {
				p.onPanic(recovered)
			}
			if req.onEnd != nil {
				req.onEnd(result.Err)
			}
			p.sendErr(pe)
			p.finishTask(req.task, result)
			return
		}

		if req.onEnd != nil {
			req.onEnd(result.Err)
		}
		if result.Err != nil {
			p.failed.Add(1)
			p.sendErr(result.Err)
		} else {
			p.completed.Add(1)
		}
		p.finishTask(req.task, result)
	}()

	if err := req.ctx.Err(); err != nil {
		result.Err = err
		return
	}

	if p.limiter != nil {
		if err := p.limiter.Wait(req.ctx); err != nil {
			result.Err = err
			return
		}
	}

	ctxWithWorkerID := context.WithValue(req.ctx, workerIDKey{}, wid)

	if req.onStart != nil {
		req.onStart(ctxWithWorkerID)
	}

	result.Err = req.job(ctxWithWorkerID)
}
