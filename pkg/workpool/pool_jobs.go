package workpool

import "context"

type request struct {
	ctx      context.Context
	job      Job
	task     *Task
	priority int
	onStart  func(context.Context)
	onEnd    func(error)
}

type Job func(context.Context) error

type JobOptions struct {
	Context  context.Context
	Priority int
	OnStart  func(context.Context)
	OnEnd    func(error)
}
