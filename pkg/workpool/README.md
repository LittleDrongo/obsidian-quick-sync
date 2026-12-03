# workpool

`workpool` это пакет для запуска `Job`-задач через фиксированный пул воркеров с очередью, приоритетом, `panic` recovery, graceful shutdown и optional rate limiting.

## Базовый сценарий

1. Создать пул через `workpool.New`.
2. Запускать задачи через `Submit`, `Go` или `GoJobs`.
3. Если нужен результат задачи, ждать его через `Task.Wait`.
4. Если нужно дождаться набора задач, использовать `WaitAll` или `WaitAllAsync`.
5. Если приложение должно жить до сигнала остановки, использовать `Serve`.
6. Если остановка инициируется вручную, использовать `Shutdown` или `ShutdownContext`.

## Основные типы

- `Pool` — основной объект пула.
- `Job` — функция задачи: `func(context.Context) error`.
- `JobOptions` — параметры запуска задачи.
- `Task` — handle для ожидания результата конкретной задачи.
- `TaskResult` — итог выполнения задачи.
- `Options` — конфигурация создания пула.
- `ServeOptions` — обработчики начала и конца graceful shutdown в `Serve`.
- `Snapshot` — снимок состояния пула.

## Создание пула

### `New(opts Options) (*Pool, error)`

Создаёт пул, валидирует конфигурацию и сразу запускает воркеры.

Поля `Options`:

- `Workers` — количество воркеров, обязательно `> 0`.
- `QueueSize` — размер очереди задач.
- `ErrorBuffer` — размер буфера канала ошибок.
- `OnFull` — политика поведения при переполнении очереди.
- `RateLimitRPS` — ограничение запуска задач в секунду.
- `RateBurst` — burst для rate limiter.
- `OnPanic` — callback, который вызывается после recovery panic внутри задачи.

Политики `OnFullPolicy`:

- `OnFullBlock` — ждать освобождения места в очереди.
- `OnFullFailFast` — сразу вернуть `ErrQueueFull`.
- `OnFullDropNewest` — отбросить новую задачу.

## Запуск задач

### `Submit(job Job, options JobOptions) error`

Ставит задачу в пул без возврата `Task`.

Использовать, когда результат задачи не нужен, но важно только успешное принятие задачи в пул.

### `Go(job Job, options JobOptions) (*Task, error)`

Ставит задачу в пул и возвращает `Task`.

Использовать, когда нужно потом дождаться результата конкретной задачи.

### `GoJobs(options JobOptions, jobs ...Job) ([]*Task, error)`

Пакетно ставит несколько задач с одинаковыми `JobOptions`.

Возвращает массив `Task` в том же порядке, в котором были переданы `jobs`.

### `JobOptions`

- `Context` — контекст конкретной задачи.
- `Priority` — числовой приоритет задачи.
- `OnStart` — callback перед выполнением задачи на воркере.
- `OnEnd` — callback после завершения задачи.

Если `Context` не передан, используется `context.Background()`.

## Ожидание результатов

### `Task.Done() <-chan signal`

Низкоуровневый канал завершения задачи.

Обычно удобнее использовать `Task.Wait`.

### `Task.Wait(ctx context.Context) (TaskResult, error)`

Ждёт завершения задачи или отмены внешнего `ctx`.

`TaskResult` содержит:

- `Err` — ошибка выполнения задачи.
- `PanicValue` — значение panic, если задача упала и была восстановлена.
- `PanicStack` — stack trace panic.
- `WorkerID` — идентификатор воркера.
- `StartedAt` — время старта.
- `FinishedAt` — время завершения.

### `WaitAll(ctx context.Context, tasks []*Task) error`

Ждёт завершения всех задач и возвращает первую ошибку ожидания или выполнения.

### `WaitAllAsync(tasks []*Task) <-chan error`

То же самое, но в отдельной goroutine.

## Управление пулом

### `Resize(workers int) (int, error)`

Меняет количество воркеров на лету.

Если `workers <= 0`, возвращает `ErrResizeNonPositive`.

### `Snapshot() Snapshot`

Возвращает текущее состояние пула:

- число воркеров
- длину очереди
- число running jobs
- счётчики completed / failed / panics
- счётчики dropped tasks / dropped errors
- флаг активного shutdown

### `Errors() <-chan error`

Возвращает общий канал ошибок выполнения задач.

### `DroppedTasks() uint64`

Возвращает число задач, отброшенных политикой `OnFullDropNewest`.

### `DroppedErrors() uint64`

Возвращает число ошибок, не попавших в буфер `Errors()`.

## Graceful shutdown

### `Serve(options ServeOptions) error`

Блокирует вызывающий код и ждёт системный сигнал остановки.

После сигнала вызывает:

1. `OnStartShutdown`
2. graceful shutdown пула
3. `OnEndShutdown`

`ServeOptions`:

- `OnStartShutdown` — хук начала shutdown.
- `OnEndShutdown` — хук конца shutdown.
- `TimeOut` — timeout graceful shutdown.

Это основной метод для long-running приложения, где `main` должен жить до сигнала завершения процесса.

### `Shutdown(timeOut time.Duration) error`

Запускает graceful shutdown с timeout.

Новые задачи больше не принимаются, уже принятые задачи дренируются до завершения или до истечения timeout.

### `ShutdownContext(ctx context.Context) error`

То же самое, но с внешним `context.Context`.

## Вспомогательный API

### `WorkerID(ctx context.Context) (int64, bool)`

Достаёт ID воркера из контекста задачи.

Обычно используется внутри `Job` или в `OnStart`.

## Ошибки

- `ErrPoolClosed` — пул уже закрывается и новые задачи не принимает.
- `ErrAlreadyShutdown` — shutdown уже был начат ранее.
- `ErrQueueFull` — очередь заполнена в режиме `OnFullFailFast`.
- `ErrResizeNonPositive` — передано невалидное число воркеров в `Resize`.
- `ErrNilJob` — в пул передан `nil` job.
- `ErrTaskDropped` — задача отброшена политикой `OnFullDropNewest`.

## Минимальный пример

```go
pool, err := workpool.New(workpool.Options{
    Workers:     4,
    QueueSize:   16,
    ErrorBuffer: 16,
    OnFull:      workpool.OnFullBlock,
})
if err != nil {
    return err
}

task, err := pool.Go(func(ctx context.Context) error {
    return nil
}, workpool.JobOptions{})
if err != nil {
    return err
}

if _, err := task.Wait(context.Background()); err != nil {
    return err
}

return pool.Serve(workpool.ServeOptions{
    OnStartShutdown: func() {},
    OnEndShutdown:   func() {},
    TimeOut:         30 * time.Second,
})
```
