// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title R0Rooms
/// @notice The paper of r0 rooms, page by page. Each page is gzip of lines of JSON, one per entry of the house, in order.
///         Pages are counted from 0 and must follow each other without a gap. Nothing is stored: the words live in the
///         event log. Roles: the owner (set in the constructor) alone changes roles; a writer may only write pages.
contract R0Rooms {
    address public owner;
    mapping(address => bool) public writers;
    uint256 public pages;
    uint64 public nextLine = 1;

    event Page(uint256 indexed page, uint64 firstLine, uint32 lines, bytes data);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event WriterSet(address indexed writer, bool allowed);
    error NotOwner();
    error NotWriter();
    error ZeroAddress();
    error WrongLine(uint64 expected, uint64 got);
    error Empty();

    constructor(address owner_, address writer_) {
        if (owner_ == address(0) || writer_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
        writers[writer_] = true;
        emit WriterSet(writer_, true);
    }

    function setWriter(address w, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        writers[w] = allowed;
        emit WriterSet(w, allowed);
    }

    function transferOwnership(address n) external {
        if (msg.sender != owner) revert NotOwner();
        if (n == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    /// @notice Writes lines first .. first+n-1. `first` must be the next line, so no line is missing or written twice.
    function write(uint64 first, uint32 n, bytes calldata data) external returns (uint256 page) {
        if (!writers[msg.sender]) revert NotWriter();
        if (n == 0 || data.length == 0) revert Empty();
        if (first != nextLine) revert WrongLine(nextLine, first);
        nextLine = first + n;
        page = pages++;
        emit Page(page, first, n, data);
    }
}
