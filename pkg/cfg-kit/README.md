# cfgkit

YAML-конфиг с валидацией, сохранением и комментариями из тегов структуры.

Пакет лежит в репозитории проекта: `pkg/cfg-kit`, импорт — `quicksync/pkg/cfg-kit`.
Отдельная зависимость и `replace` не нужны: это часть модуля.

Пример `main.go`:

```go
package main

import (
    "errors"
    "log"

    "quicksync/pkg/cfg-kit"
)

type DataBaseConfig struct {
    cfgkit.ConfigKit `yaml:"-"`
    Host string `yaml:"host" head:"Подключение к базе данных" line:"Адрес сервера"`
    Port int    `yaml:"port" line:"Порт PostgreSQL"`
    Name string `yaml:"name" head:"Настройки базы" line:"Имя базы данных"`
}

// Необязательно: без своего Validate проверка возвращает nil.
func (c *DataBaseConfig) Validate() error {
    if c.Host == "" || c.Name == "" {
        return errors.New("host и name обязательны")
    }
    if c.Port < 1 || c.Port > 65535 {
        return errors.New("port должен быть от 1 до 65535")
    }
    return nil
}

func main() {
    cfg, err := cfgkit.Load("database.yaml", DataBaseConfig{
        Host: "localhost",
        Port: 5432,
        Name: "app",
    })
    if err != nil { log.Fatal(err) }

    log.Printf("База %s на %s:%d", cfg.Name, cfg.Host, cfg.Port)

    // Сохранить изменения в database.yaml.
    cfg.Name = "app_prod"
    if err := cfg.Save(); err != nil { log.Fatal(err) }

    // Перечитать файл в тот же экземпляр.
    if err := cfg.Reload(); err != nil { log.Fatal(err) }
}
```

### Тэги
- `head` — комментарий над полем
- `line` — справа от значения
- `commented:"true"` — записать поле как закомментированный пример.

### Поведение
- **Файла нет:** валидируем defaults, создаём файл и используем конфиг.
- **Файл есть:** читаем и валидируем без defaults, даже если он пустой.
- **Копия конфига:** после `Load` конфиг нельзя копировать — `Save`/`Reload` работают только с исходным указателем.
