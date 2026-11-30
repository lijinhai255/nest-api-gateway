// 本文件只复制到git archive工作副本的router目录；不修改Go来源仓库。
package router

import (
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/gin-gonic/gin"
)

// inventoryBinding记录实际generation中的provider及路由投影，不输出源码/配置/凭证。
type inventoryBinding struct {
	Plugin    string `json:"plugin"`
	Method    string `json:"method"`
	Path      string `json:"path"`
	Type      string `json:"type"`
	Pinned    bool   `json:"pinned"`
	OwnPrefix bool   `json:"own_prefix"`
}

// inventoryRegistration是Gin实际方法/路径与最后处理器；完整鉴权链另按group记录。
type inventoryRegistration struct {
	Method  string `json:"method"`
	Path    string `json:"path"`
	Handler string `json:"handler"`
}

// inventoryScenario仅描述合成启停/override，不等于线上实际生效插件。
type inventoryScenario struct {
	Name          string                  `json:"name"`
	Generation    uint64                  `json:"generation"`
	Plugins       []string                `json:"plugins"`
	PluginDetails []map[string]any        `json:"plugin_details"`
	Outer         []inventoryRegistration `json:"outer_registrations"`
	Inner         []inventoryRegistration `json:"inner_registrations"`
	Bindings      []inventoryBinding      `json:"bindings"`
	Groups        []map[string]any        `json:"groups"`
	Skipped       []map[string]string     `json:"skipped"`
	Errors        map[string]string       `json:"routing_errors"`
	MutationError string                  `json:"mutation_error,omitempty"`
}

// inventorySource只生成有界合成插件；业务hook永不调用，若误调用立即抛错。
func inventorySource(key, version, model, path string) string {
	return fmt.Sprintf(`export const meta={apiVersion:1,key:%q,name:%q,version:%q,author:{name:"Synthetic audit"},models:[%q],fetchMode:"per_task",routes:[{method:"POST",path:%q,type:"submit",decode:"decode",render:"render"}]}; export const native={decode(){throw Error("AUDIT MUST NOT EXECUTE HOOKS")},render(){throw Error("AUDIT MUST NOT EXECUTE HOOKS")}}; export function buildSubmitRequest(){throw Error("AUDIT MUST NOT EXECUTE HOOKS")}; export function parseSubmitResponse(){throw Error("AUDIT MUST NOT EXECUTE HOOKS")}; export function buildQueryRequest(){throw Error("AUDIT MUST NOT EXECUTE HOOKS")}; export function parseTaskResult(){throw Error("AUDIT MUST NOT EXECUTE HOOKS")};`, key, key, version, model, path)
}

// inventoryFunctionName获取真实handler符号；不能把闭包位置误称内部业务已验证。
func inventoryFunctionName(handler gin.HandlerFunc) string {
	return runtime.FuncForPC(reflect.ValueOf(handler).Pointer()).Name()
}

// inventoryRegistrations稳定排序实际Gin路由，不发任何HTTP请求。
func inventoryRegistrations(engine *gin.Engine) []inventoryRegistration {
	rows := make([]inventoryRegistration, 0)
	for _, route := range engine.Routes() {
		rows = append(rows, inventoryRegistration{route.Method, route.Path, route.Handler})
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Method+" "+rows[i].Path < rows[j].Method+" "+rows[j].Path })
	return rows
}

// TestRuntimeRouteInventory只编译/注册与枚举；绝不调用main/InitResources/数据库或网络hook。
func TestRuntimeRouteInventory(t *testing.T) {
	gin.SetMode(gin.TestMode)
	if model.DB != nil || model.LOG_DB != nil {
		t.Fatal("registration audit requires uninitialized database handles")
	}
	previousRegistry, previousDispatcher, previousMaster := jsplugin.DefaultRegistry, defaultPluginDispatcher, common.IsMasterNode
	t.Cleanup(func() {
		jsplugin.DefaultRegistry = previousRegistry
		defaultPluginDispatcher = previousDispatcher
		common.IsMasterNode = previousMaster
	})
	t.Setenv("TRUSTED_PROXIES", "none")
	t.Setenv("FRONTEND_BASE_URL", "")
	common.IsMasterNode = false
	// sources来自嵌入工厂JS，不加载用户DB/环境；无TestMain或package init会初始化DB。
	sources := make(map[string]string)
	for _, plugin := range previousRegistry.Generation().Plugins() {
		source, err := plugins.Source(plugin.Meta.Key)
		if err != nil {
			t.Fatal(err)
		}
		sources[plugin.Meta.Key] = source
	}
	if len(sources) != 21 {
		t.Fatalf("review changed factory set: got %d", len(sources))
	}
	keys := make([]string, 0, len(sources))
	for key := range sources {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	rows := make([]inventoryScenario, 0)
	// scenarios显式列出合成配置，不读取Go生产options或上传插件表。
	scenarios := []string{"factory", "master_off", "disabled_seed3d", "override_seed3d", "host_collision", "namespace_collision", "rejected_case_conflict", "duplicate_override_key", "frontend_redirect", "master_ignores_frontend"}
	for _, name := range scenarios {
		t.Run(name, func(t *testing.T) {
			registry := jsplugin.NewRegistry()
			for _, key := range keys {
				if _, err := registry.RegisterFactory(sources[key], jsplugin.Options{Key: key}); err != nil {
					t.Fatal(err)
				}
			}
			jsplugin.DefaultRegistry = registry
			defaultPluginDispatcher = &pluginRouteDispatcher{registry: registry}
			common.IsMasterNode = name == "master_ignores_frontend"
			if name == "frontend_redirect" || name == "master_ignores_frontend" {
				t.Setenv("FRONTEND_BASE_URL", "https://frontend.invalid")
			} else {
				t.Setenv("FRONTEND_BASE_URL", "")
			}
			// outer只注册处理器，没有Listen/ServeHTTP，数据库句柄保持未初始化。
			outer := gin.New()
			SetRouter(outer, WebAssets{IndexPage: []byte("synthetic frontend")})
			compile := func(key, model, path string) *jsplugin.LoadedPlugin {
				plugin, err := jsplugin.CompilePlugin(inventorySource(key, "9.0.0", model, path), jsplugin.Options{Key: key})
				if err != nil {
					t.Fatal(err)
				}
				return plugin
			}
			mutationError := ""
			switch name {
			case "master_off":
				registry.SetEnabled(false)
			case "disabled_seed3d":
				registry.SetDisabledFactoryKeys([]string{"seed3d"})
			case "override_seed3d":
				if err := registry.ReplaceOverrides([]*jsplugin.LoadedPlugin{compile("seed3d", "audit-model", "/seed3d/audit")}); err != nil {
					t.Fatal(err)
				}
			case "host_collision":
				if err := registry.ReplaceOverrides([]*jsplugin.LoadedPlugin{compile("audit-host", "audit-model", "/api/setup")}); err != nil {
					t.Fatal(err)
				}
			case "namespace_collision":
				if err := registry.ReplaceOverrides([]*jsplugin.LoadedPlugin{compile("audit-shadow", "audit-model", "/seed3d/v1/tasks")}); err != nil {
					t.Fatal(err)
				}
			case "rejected_case_conflict":
				err := registry.ReplaceOverrides([]*jsplugin.LoadedPlugin{compile("audit-one", "AUDIT-MODEL", "/audit-one/tasks"), compile("audit-two", "audit-model", "/audit-two/tasks")})
				if err != nil {
					t.Fatal(err)
				}
				if registry.RoutingErrors()["audit-two"] == "" {
					t.Fatal("expected source routing admission rejection")
				}
				if _, exists := registry.Generation().Get("audit-two"); exists {
					t.Fatal("conflicting plugin was admitted")
				}
			case "duplicate_override_key":
				err := registry.ReplaceOverrides([]*jsplugin.LoadedPlugin{compile("audit-dup", "first-model", "/audit-dup/first"), compile("audit-dup", "second-model", "/audit-dup/second")})
				if err == nil {
					t.Fatal("expected duplicate override key rejection")
				}
				mutationError = err.Error()
			}
			generation := registry.Generation()
			row := inventoryScenario{Name: name, Outer: inventoryRegistrations(outer), Plugins: []string{}, Inner: []inventoryRegistration{}, Bindings: []inventoryBinding{}, Groups: []map[string]any{}, Skipped: []map[string]string{}, Errors: registry.RoutingErrors(), MutationError: mutationError}
			row.Generation = generation.Number
			row.PluginDetails = []map[string]any{}
			overrides := registry.ActiveOverridePlugins()
			for _, plugin := range generation.Plugins() {
				row.Plugins = append(row.Plugins, plugin.Meta.Key)
				_, override := overrides[plugin.Meta.Key]
				row.PluginDetails = append(row.PluginDetails, map[string]any{"key": plugin.Meta.Key, "version": plugin.Meta.Version, "factory_key": generation.FactoryKey(plugin.Meta.Key), "active_override": override})
			}
			if inner, ok := generation.RuntimeHandler().(*gin.Engine); ok {
				row.Inner = inventoryRegistrations(inner)
			}
			for _, binding := range generation.Routes() {
				row.Bindings = append(row.Bindings, inventoryBinding{binding.Plugin.Meta.Key, binding.Route.Method, binding.Route.Path, string(binding.Route.Type), binding.Pinned, binding.OwnPrefix})
			}
			for _, group := range generation.RouteGroups() {
				handlers := []string{}
				providers := []string{}
				for _, handler := range productionPluginRouteHandlers(generation, group) {
					handlers = append(handlers, inventoryFunctionName(handler))
				}
				for _, binding := range group.Bindings {
					providers = append(providers, binding.Plugin.Meta.Key)
				}
				row.Groups = append(row.Groups, map[string]any{"method": group.Method, "gin_path": group.GinPath, "providers": providers, "handlers": handlers})
			}
			for _, skipped := range generation.SkippedRoutes() {
				row.Skipped = append(row.Skipped, map[string]string{"plugin": skipped.PluginKey, "method": skipped.Route.Method, "path": skipped.Route.Path, "reason": skipped.Reason})
			}
			if len(row.Groups) != len(row.Inner) {
				t.Fatal("generation groups differ from actual inner Gin registrations")
			}
			if name == "master_off" && (len(row.Plugins) != 0 || len(row.Inner) != 0) {
				t.Fatal("master switch did not remove plugin routes")
			}
			if name == "disabled_seed3d" {
				for _, plugin := range row.Plugins {
					if plugin == "seed3d" {
						t.Fatal("disabled factory remains")
					}
				}
			}
			if name == "override_seed3d" {
				found := false
				for _, route := range row.Inner {
					if route.Path == "/seed3d/audit" {
						found = true
					}
					if strings.HasPrefix(route.Path, "/seed3d/v1/tasks") {
						t.Fatal("old factory native route survived override")
					}
				}
				if !found {
					t.Fatal("override native route missing")
				}
			}
			if name == "host_collision" || name == "namespace_collision" {
				if len(row.Skipped) == 0 {
					t.Fatal("expected unpinned collision evidence")
				}
			}
			if len(row.Outer) == 0 {
				t.Fatal("outer routes missing")
			}
			if model.DB != nil || model.LOG_DB != nil {
				t.Fatal("registration initialized a database handle")
			}
			rows = append(rows, row)
		})
	}
	// output由调用方给出只属于archive副本的路径，不使用真实业务环境配置。
	output := os.Getenv("ROUTE_INVENTORY_OUT")
	if output == "" {
		t.Fatal("explicit synthetic output path required")
	}
	// hostRows来自真实HostProtocols与resolver；这里只登记，不执行任何控制器。
	hostRows := make([]map[string]any, 0)
	for _, protocol := range jsplugin.HostProtocols() {
		for _, operation := range protocol.Operations {
			handlers, err := taskPluginProtocolHandlers(protocol.Name, operation.Name)
			if err != nil {
				t.Fatal(err)
			}
			names := []string{}
			for _, handler := range handlers {
				names = append(names, inventoryFunctionName(handler))
			}
			for _, method := range operation.Methods {
				hostRows = append(hostRows, map[string]any{"protocol": protocol.Name, "operation": operation.Name, "method": method, "path": operation.Path, "handlers": names})
			}
		}
	}
	if len(hostRows) != 8 {
		t.Fatal("review changed host protocol registrations")
	}
	commit := os.Getenv("ROUTE_INVENTORY_SOURCE_COMMIT")
	if len(commit) != 40 {
		t.Fatal("explicit archived source commit required")
	}
	encoded, err := json.MarshalIndent(map[string]any{"schema_version": 1, "source_commit": commit, "go_version": runtime.Version(), "scope": "Isolated registration-only synthetic matrix; no HTTP/listen/DB/provider execution", "host_protocol_routes": hostRows, "scenarios": rows}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(output, append(encoded, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
}
