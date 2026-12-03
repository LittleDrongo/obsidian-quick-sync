package workpool

import (
	"context"
	"fmt"
)

func WaitAll(ctx context.Context, tasks []*Task) error {
	for i, task := range tasks {
		result, err := task.Wait(ctx)
		if err != nil {
			return fmt.Errorf("workpool: wait task %d: %w", i+1, err)
		}
		if result.Err != nil {
			return fmt.Errorf("workpool: task %d failed: %w", i+1, result.Err)
		}
	}

	return nil
}

func WaitAllAsync(tasks []*Task) <-chan error {
	done := make(chan error, 1)

	go func() {
		done <- WaitAll(context.Background(), tasks)
	}()

	return done
}
