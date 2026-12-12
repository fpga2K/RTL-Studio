// Example Verilog-2001 submodule: two-flop synchroniser.
module ff_sync (
    input  wire clk,
    input  wire rst,
    input  wire async_level,
    output wire sync_level
);

    reg stage0;
    reg stage1;

    always @(posedge clk or posedge rst) begin
        if (rst) begin
            stage0 <= 1'b0;
            stage1 <= 1'b0;
        end else begin
            stage0 <= async_level;
            stage1 <= stage0;
        end
    end

    assign sync_level = stage1;

endmodule