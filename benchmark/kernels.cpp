// Accelerate dot products in the archived JavaScript policies.
// SIMD lanes are different output rows. Never reorder a row's products.
#define NAPI_VERSION 8
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <iterator>
#include <memory>
#include <node_api.h>
#include <stdexcept>
#include <vector>
#if defined(__AVX2__)
#include <immintrin.h>
#endif

namespace {
constexpr size_t tile = 16;
constexpr napi_type_tag dense_tag{0x830d765c3f59e213ULL, 0x90c31aa420e48760ULL};
void check(napi_status status) {
    if (status != napi_ok)
        throw std::runtime_error("Node-API operation failed");
}
void require(bool ok, const char *message) {
    if (!ok)
        throw std::invalid_argument(message);
}
template <size_t N> std::array<napi_value, N> args(napi_env env, napi_callback_info info) {
    std::array<napi_value, N> values{};
    size_t count = N;
    check(napi_get_cb_info(env, info, &count, values.data(), nullptr, nullptr));
    require(count == N, "Missing kernel argument");
    return values;
}
struct View {
    void *ptr = nullptr;
    size_t size = 0;
    napi_typedarray_type type{};
    View(napi_env env, napi_value value) {
        check(napi_get_typedarray_info(env, value, &type, &size, &ptr, nullptr, nullptr));
        require(ptr && size, "Expected a non-empty typed array");
    }
    float *floats() const {
        require(type == napi_float32_array, "Expected Float32Array");
        return static_cast<float *>(ptr);
    }
    double *doubles() const {
        require(type == napi_float64_array, "Expected Float64Array");
        return static_cast<double *>(ptr);
    }
};

struct Dense {
    size_t width, height;
    std::vector<float> blocks, bias, scale;
    Dense(View a, View b, const float *scales) {
        height = b.size;
        require(height <= 8192 && a.size % height == 0 && a.size / height <= 8192 &&
                    a.size <= 16 * 1024 * 1024,
                "Invalid weight dimensions");
        width = a.size / height;
        require(a.type == napi_int8_array || a.type == napi_float32_array,
                "Expected int8 or float32 weights");
        bias.assign(b.floats(), b.floats() + height);
        if (scales)
            scale.assign(scales, scales + height);
        else
            scale.assign(height, 1.f);
        blocks.resize((height + tile - 1) / tile * tile * width);
        // Tiling keeps consecutive rows in registers, without horizontal reduction.
        for (size_t i = 0; i < height; ++i)
            for (size_t j = 0; j < width; ++j) {
                const auto index = i * width + j;
                blocks[((i / tile) * width + j) * tile + i % tile] =
                    a.type == napi_int8_array ? static_cast<const int8_t *>(a.ptr)[index]
                                              : static_cast<const float *>(a.ptr)[index];
            }
    }
    void apply(const float *x, float *out) const {
        for (size_t start = 0; start < height; start += tile) {
            const float *w = blocks.data() + start * width;
            alignas(32) double total[tile]{};
            size_t j = 0;
#if defined(__AVX2__)
            __m256d accum[4]{};
            for (; j + 8 <= width; j += 8) {
                __m256d part[4]{};
                for (size_t k = 0; k < 8; ++k) {
                    const auto v = _mm256_set1_pd(x[j + k]);
                    const auto row = w + (j + k) * tile;
                    for (size_t r = 0; r < 4; ++r) {
                        const auto z = _mm256_cvtps_pd(_mm_loadu_ps(row + 4 * r));
                        part[r] = _mm256_add_pd(part[r], _mm256_mul_pd(v, z));
                    }
                }
                for (size_t r = 0; r < 4; ++r)
                    accum[r] = _mm256_add_pd(accum[r], part[r]);
            }
            for (size_t r = 0; r < 4; ++r)
                _mm256_store_pd(total + 4 * r, accum[r]);
#else
            for (; j + 8 <= width; j += 8) {
                double part[tile]{};
                for (size_t k = 0; k < 8; ++k)
                    for (size_t r = 0; r < tile; ++r)
                        part[r] += double(x[j + k]) * w[(j + k) * tile + r];
                for (size_t r = 0; r < tile; ++r)
                    total[r] += part[r];
            }
#endif
            for (; j < width; ++j)
                for (size_t r = 0; r < tile; ++r)
                    total[r] += double(x[j]) * w[j * tile + r];
            for (size_t r = 0; r < std::min(tile, height - start); ++r) {
                const auto k = start + r;
                out[k] = static_cast<float>(bias[k] + scale[k] * total[r]);
            }
        }
    }
};
void dispose(napi_env, void *data, void *) {
    delete static_cast<Dense *>(data);
}

napi_value pack(napi_env env, napi_callback_info info) {
    auto a = args<3>(env, info);
    const View weights(env, a[0]), bias(env, a[1]);
    napi_valuetype t;
    check(napi_typeof(env, a[2], &t));
    float *scales = nullptr;
    if (t != napi_null) {
        View v(env, a[2]);
        require(v.size == bias.size, "Wrong scale count");
        scales = v.floats();
    }
    auto layer = std::make_unique<Dense>(weights, bias, scales);
    napi_value value;
    check(napi_create_object(env, &value));
    check(napi_type_tag_object(env, value, &dense_tag));
    check(napi_wrap(env, value, layer.get(), dispose, nullptr, nullptr));
    layer.release();
    return value;
}
napi_value linear(napi_env env, napi_callback_info info) {
    auto a = args<4>(env, info);
    bool ok = false;
    check(napi_check_object_type_tag(env, a[0], &dense_tag, &ok));
    require(ok, "Invalid layer");
    void *raw = nullptr;
    check(napi_unwrap(env, a[0], &raw));
    const auto &layer = *static_cast<const Dense *>(raw);
    const View x(env, a[1]), y(env, a[2]);
    double offset = 0;
    check(napi_get_value_double(env, a[3], &offset));
    require(offset >= 0 && offset <= x.size && offset == std::floor(offset) &&
                layer.width <= x.size - size_t(offset) && y.size >= layer.height,
            "Invalid input or output bounds");
    layer.apply(x.floats() + size_t(offset), y.floats());
    return a[2];
}
// The earlier predictors accumulate one term at a time in JS Number precision.
// Columns are contiguous, so SIMD can cover independent outputs without
// changing the sequence of additions. Keep the nonlinear output in JS.
napi_value predict(napi_env env, napi_callback_info info) {
    auto a = args<5>(env, info);
    const View input(env, a[0]), output(env, a[4]);
    require(input.size == 48 && output.size <= 64, "Invalid predictor shape");
    const double *x = input.doubles();
    alignas(32) double scratch[2][64];
    size_t width = input.size;
    for (int k = 0; k < 3; ++k) {
        const View layer(env, a[k + 1]);
        size_t height = layer.size / (width + 2);
        require(height && height <= 64 && height * (width + 2) == layer.size, "Invalid packed layer");
        if (k == 2)
            require(height == output.size, "Invalid predictor output");
        double *y = k == 2 ? output.doubles() : scratch[k];
        const double *w = layer.doubles();
        std::fill_n(y, height, 0.);
        for (size_t i = 0; i < width; ++i) {
            double v = x[i];
            for (size_t j = 0; j < height; ++j)
                y[j] += v * w[j];
            w += height;
        }
        for (size_t j = 0; j < height; ++j) {
            double z = y[j] * w[j] + w[height + j];
            y[j] = k == 2 ? z : std::max(0., z);
        }
        x = y;
        width = height;
    }
    return a[4];
}
template <napi_callback fn> napi_value protect(napi_env env, napi_callback_info info) {
    try {
        return fn(env, info);
    } catch (const std::exception &error) {
        napi_throw_error(env, nullptr, error.what());
        return nullptr;
    }
}
} // namespace

NAPI_MODULE_INIT() {
    napi_value isa;
#if defined(__AVX2__)
    const char *name = "AVX2";
#else
    const char *name = "portable";
#endif
    napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &isa);
    napi_set_named_property(env, exports, "isa", isa);
    const napi_property_descriptor methods[] = {
        {"pack", nullptr, protect<pack>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"linear", nullptr, protect<linear>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"predict", nullptr, protect<predict>, nullptr, nullptr, nullptr, napi_default, nullptr}};
    if (napi_define_properties(env, exports, std::size(methods), methods) != napi_ok)
        return nullptr;
    return exports;
}
