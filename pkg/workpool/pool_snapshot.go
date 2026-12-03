package workpool

import "time"

type Snapshot struct {
	Timestamp      time.Time
	Workers        int64
	QueueLen       int
	QueueCap       int
	RunningJobs    int64
	Submitted      uint64
	Completed      uint64
	Failed         uint64
	Panics         uint64
	DroppedTasks   uint64
	DroppedErrors  uint64
	ShutdownActive bool
	Progress       uint64
}
